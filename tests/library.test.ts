import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, isNull, lt, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { books as booksTable, borrowRequests, copies, fines, holds, libraries, loans, notifications, returnRequests, reviews } from "@/lib/db/schema";
import {
  addCopies,
  addFine,
  borrowBook,
  cancelHold,
  checkInByBarcode,
  getBalance,
  getBook,
  markLoanLost,
  notifyWaitlistAvailability,
  placeHold,
  renewLoan,
  resolveFine,
  returnLoan,
  searchBooks,
  updateCopy,
} from "@/lib/library";
import {
  checkoutBorrowRequest,
  createBorrowRequest,
  expireLapsedRequests,
  withdrawBorrowRequest,
} from "@/lib/borrow-requests";
import { createReturnRequest } from "@/lib/return-requests";
import { generateReminders } from "@/lib/reminders";
import { DAY, makeBook, makeHold, makeLibrary, makeLoan, makeUser, openLoans, resetDb } from "./helpers/db";
import type { DB } from "@/lib/db/client";
import type { Library } from "@/lib/db/schema";
import { updateLibrarySettings } from "@/lib/actions/library";
import { authorize, type CurrentUser } from "@/lib/session";

// Point the library code at a fresh in-memory Postgres instead of the app database.
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("./helpers/db");
  const db = createTestDb();
  return { getDb: () => db };
});
vi.mock("@/lib/session", () => ({ authorize: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: (key: string) => key }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

let db: DB;
let lib: Library; // default rules: 14 days, 5 books, 2 renewals, 3-day pickup, ₹25/day, cap ₹1,000, block at ₹500

beforeAll(async () => {
  db = await getDb();
});

beforeEach(async () => {
  await resetDb(db);
  lib = await makeLibrary(db);
});

async function holdStatus(holdId: string) {
  const hold = await db.query.holds.findFirst({ where: eq(holds.id, holdId) });
  return hold?.status;
}

async function available(bookId: string) {
  const [book] = await searchBooks({ q: "", sort: "title" }).then((list) => list.filter((b) => b.id === bookId));
  return book.available;
}

const borrow = (bookId: string, userId: string, extra: { actorId?: string; barcode?: string } = {}) =>
  borrowBook({ bookId, userId, actorId: extra.actorId ?? userId, barcode: extra.barcode });

describe("borrowing", () => {
  it("borrows without a library id and keeps the loan limit", async () => {
    await db.update(libraries).set({ maxLoans: 1 }).where(eq(libraries.id, lib.id));
    const member = await makeUser(db);
    const first = await makeBook(db);
    const second = await makeBook(db);

    await borrowBook({ bookId: first.id, userId: member.id, actorId: member.id });

    await expect(borrowBook({ bookId: second.id, userId: member.id, actorId: member.id })).rejects.toThrow(/Loan limit reached/);
  });

  it("lends a copy for the library's loan period and reduces availability", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 2);

    const before = Date.now();
    const { loan, barcode } = await borrow(book.id, member.id);

    const days = (loan.dueAt.getTime() - before) / DAY;
    expect(days).toBeGreaterThan(13.99);
    expect(days).toBeLessThan(14.01);
    expect(barcode).toMatch(new RegExp(`^${lib.code}-`));
    expect(loan.issuedById).toBeNull();
    expect(await available(book.id)).toBe(1);
  });

  it("uses current circulation settings for loan limits", async () => {
    await db.update(libraries).set({ loanDays: 21, maxLoans: 1 }).where(eq(libraries.id, lib.id));
    const member = await makeUser(db);
    const [a, b] = [await makeBook(db), await makeBook(db)];

    const { loan } = await borrow(a.id, member.id);
    expect(Math.round((loan.dueAt.getTime() - loan.borrowedAt.getTime()) / DAY)).toBe(21);
    await expect(borrow(b.id, member.id)).rejects.toThrow(/Loan limit reached \(1 book at a time\)/);
  });

  it("records the librarian and the exact copy when staff check a book out", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 3);
    const all = await db.query.copies.findMany({ where: eq(copies.bookId, book.id) });

    const { loan, barcode } = await borrow(book.id, member.id, { actorId: librarian.id, barcode: all[2].barcode.toLowerCase() });

    expect(loan.issuedById).toBe(librarian.id);
    expect(barcode).toBe(all[2].barcode);
    expect(loan.copyId).toBe(all[2].id);
  });

  it("never lends a withdrawn or lost copy", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 2);
    const all = await db.query.copies.findMany({ where: eq(copies.bookId, book.id) });
    await db.update(copies).set({ status: "withdrawn" }).where(eq(copies.id, all[0].id));
    await db.update(copies).set({ status: "lost" }).where(eq(copies.id, all[1].id));

    expect(await available(book.id)).toBe(0);
    await expect(borrow(book.id, member.id)).rejects.toThrow(/No copies available/);
  });

  it("refuses when every copy is on loan", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    await borrow(book.id, a.id);

    await expect(borrow(book.id, b.id)).rejects.toThrow(/No copies available/);
  });

  it("refuses a second copy of a book the member already has", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 3);
    await borrow(book.id, member.id);

    await expect(borrow(book.id, member.id)).rejects.toThrow(/already have this book/);
  });

  it("enforces the loan limit", async () => {
    const member = await makeUser(db);
    for (let i = 0; i < lib.maxLoans; i++) await borrow((await makeBook(db)).id, member.id);

    await expect(borrow((await makeBook(db)).id, member.id)).rejects.toThrow(/Loan limit reached/);
  });

  it("blocks new loans while the member has an overdue book", async () => {
    const member = await makeUser(db);
    await makeLoan(db, (await makeBook(db)).id, member.id, -3);
    const book = await makeBook(db);

    await expect(borrow(book.id, member.id)).rejects.toThrow(/overdue/);
    expect(await openLoans(db, book.id)).toHaveLength(0);
  });

  it("blocks new loans while unpaid fines reach the library's limit", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db);
    await addFine({ userId: member.id, amountCents: lib.blockAtCents - 1, reason: "damaged", actorId: librarian.id });
    const { loan } = await borrow(book.id, member.id); // just under the limit: fine
    await returnLoan({ loanId: loan.id, actorId: member.id, isStaff: false });

    const { fine } = await addFine({ userId: member.id, amountCents: 1, reason: "damaged", actorId: librarian.id });
    await expect(borrow(book.id, member.id)).rejects.toThrow(
      new RegExp(`Unpaid fines of ₹${(lib.blockAtCents / 100).toFixed(2)}`),
    );

    await resolveFine({ fineId: fine!.id, outcome: "paid", actorId: librarian.id });
    await expect(borrow(book.id, member.id)).resolves.toBeTruthy();
  });

  it("never lends the last copy twice when two requests arrive together", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);

    const results = await Promise.allSettled([borrow(book.id, a.id), borrow(book.id, b.id)]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await openLoans(db, book.id)).toHaveLength(1);
  });
});

describe("returning and fines", () => {
  it("returns a loan without a library id and still charges late fines", async () => {
    const member = await makeUser(db);
    const loan = await makeLoan(db, (await makeBook(db)).id, member.id, -3);

    const result = await returnLoan({ loanId: loan.id, actorId: member.id, isStaff: false });

    expect(result).toMatchObject({ late: true, fineCents: 3 * lib.finePerDayCents });
  });

  it("closes the loan and frees the copy, with no fee when on time", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db);
    const { loan } = await borrow(book.id, member.id);

    const result = await returnLoan({ loanId: loan.id, actorId: member.id, isStaff: false });

    expect(result).toMatchObject({ late: false, fineCents: 0 });
    expect(await openLoans(db, book.id)).toHaveLength(0);
    expect(await available(book.id)).toBe(1);
  });

  it("charges a late fee per calendar day and notifies the member", async () => {
    const member = await makeUser(db);
    const loan = await makeLoan(db, (await makeBook(db)).id, member.id, -3);

    const result = await returnLoan({ loanId: loan.id, actorId: member.id, isStaff: false });

    const fine = 3 * lib.finePerDayCents;
    expect(result).toMatchObject({ late: true, fineCents: fine });
    expect(await getBalance(db, member.id)).toBe(fine);
    const note = await db.query.notifications.findFirst({ where: and(eq(notifications.userId, member.id), eq(notifications.kind, "fine")) });
    expect(note?.title).toBe(`₹${(fine / 100).toFixed(2)} late fee`);
  });

  it("applies the grace period and the cap", async () => {
    await db.update(libraries).set({ finePerDayCents: 100, fineGraceDays: 2, maxFineCents: 500 }).where(eq(libraries.id, lib.id));
    const member = await makeUser(db);
    const twoLate = await makeLoan(db, (await makeBook(db)).id, member.id, -2);
    const monthLate = await makeLoan(db, (await makeBook(db)).id, member.id, -30);

    expect((await returnLoan({ loanId: twoLate.id, actorId: member.id, isStaff: false })).fineCents).toBe(0);
    expect((await returnLoan({ loanId: monthLate.id, actorId: member.id, isStaff: false })).fineCents).toBe(500);
  });

  it("checks in by barcode and records the copy's condition", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db);
    const { barcode } = await borrow(book.id, member.id);

    await checkInByBarcode({ barcode: barcode.toLowerCase(), actorId: librarian.id, condition: "damaged" });

    const copy = await db.query.copies.findFirst({ where: eq(copies.barcode, barcode) });
    expect(copy?.condition).toBe("damaged");
    await expect(checkInByBarcode({ barcode, actorId: librarian.id })).rejects.toThrow(/isn't on loan/);
    await expect(checkInByBarcode({ barcode: "NOPE-1", actorId: librarian.id })).rejects.toThrow(/No copy with barcode/);
  });

  it("refuses to return the same loan twice", async () => {
    const member = await makeUser(db);
    const loan = await makeLoan(db, (await makeBook(db)).id, member.id);
    await returnLoan({ loanId: loan.id, actorId: member.id, isStaff: false });

    await expect(returnLoan({ loanId: loan.id, actorId: member.id, isStaff: false })).rejects.toThrow(/already returned/);
  });

  it("lets members return only their own books, and staff return anyone's", async () => {
    const [owner, other] = [await makeUser(db), await makeUser(db)];
    const librarian = await makeUser(db, "librarian");
    const loan = await makeLoan(db, (await makeBook(db)).id, owner.id);

    await expect(returnLoan({ loanId: loan.id, actorId: other.id, isStaff: false })).rejects.toThrow(/your own books/);
    await expect(returnLoan({ loanId: loan.id, actorId: librarian.id, isStaff: true })).resolves.toBeTruthy();
  });

  it("returnLoan closes a pending return request as confirmed", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const loan = await makeLoan(db, (await makeBook(db)).id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });

    await returnLoan({ loanId: loan.id, actorId: librarian.id, isStaff: true });

    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) })).toMatchObject({
      status: "confirmed",
      closedById: librarian.id,
    });
    expect((await db.query.loans.findFirst({ where: eq(loans.id, loan.id) }))?.returnedAt).toBeInstanceOf(Date);
    await expect(returnLoan({ loanId: loan.id, actorId: librarian.id, isStaff: true })).rejects.toThrow(/already returned/);
  });

  it("checkInByBarcode closes a pending return request as confirmed", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const loan = await makeLoan(db, (await makeBook(db)).id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    const copy = await db.query.copies.findFirst({ where: eq(copies.id, loan.copyId) });

    await checkInByBarcode({ barcode: copy!.barcode, actorId: librarian.id });

    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) })).toMatchObject({
      status: "confirmed",
      closedById: librarian.id,
    });
  });

  it("settles a fine only once", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const { fine } = await addFine({ userId: member.id, amountCents: 300, reason: "damaged", actorId: librarian.id });

    await resolveFine({ fineId: fine!.id, outcome: "waived", actorId: librarian.id });

    expect(await getBalance(db, member.id)).toBe(0);
    await expect(resolveFine({ fineId: fine!.id, outcome: "paid", actorId: librarian.id })).rejects.toThrow(/already settled/);
  });
});

describe("copies", () => {
  it("gives new copies the next barcodes in the library's sequence", async () => {
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 0);

    const first = await addCopies({ bookId: book.id, count: 2, actorId: librarian.id });
    const second = await addCopies({ bookId: book.id, count: 1, actorId: librarian.id });

    expect(first.barcodes).toEqual([`${lib.code}-00001`, `${lib.code}-00002`]);
    expect(second.barcodes).toEqual([`${lib.code}-00003`]);
    expect(await available(book.id)).toBe(3);
  });

  it("new copies notify the waitlist instead of reserving a copy", async () => {
    const [reader, waiter] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    await makeLoan(db, book.id, reader.id);
    const hold = await makeHold(db, book.id, waiter.id, 5);

    await addCopies({ bookId: book.id, count: 1, actorId: null });

    expect(await holdStatus(hold.id)).toBe("waiting");
    const notes = await db.select().from(notifications).where(eq(notifications.userId, waiter.id));
    expect(notes).toHaveLength(1);
    expect(notes[0].dedupeKey).toMatch(new RegExp(`^hold_available:${hold.id}:copies:`));
  });

  it("can't withdraw a copy that is on loan", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db);
    const { loan } = await borrow(book.id, member.id);

    await expect(updateCopy({ copyId: loan.copyId, status: "withdrawn", actorId: librarian.id })).rejects.toThrow(/is on loan/);
  });

  it("marking a loan lost closes it, retires the copy and charges the lost-item fee", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 2);
    const { loan } = await borrow(book.id, member.id);

    const res = await markLoanLost({ loanId: loan.id, actorId: librarian.id });

    expect(res.feeCents).toBe(lib.lostItemFeeCents);
    expect(res.overdueCents).toBe(0);
    expect((await db.query.copies.findFirst({ where: eq(copies.id, loan.copyId) }))?.status).toBe("lost");
    expect(await openLoans(db, book.id)).toHaveLength(0);
    expect(await getBalance(db, member.id)).toBe(lib.lostItemFeeCents);
    // One copy left in circulation.
    expect((await getBook(book.id))?.book.totalCopies).toBe(1);
  });

  it("marking a lost loan charges overdue fine plus lost-item fee and closes a pending return request", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 2);
    const loan = await makeLoan(db, book.id, member.id, -5);
    const copy = await db.query.copies.findFirst({ where: eq(copies.id, loan.copyId) });
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    const overdue = 5 * lib.finePerDayCents;

    const res = await markLoanLost({ loanId: loan.id, actorId: librarian.id });

    const memberFines = await db.select().from(fines).where(eq(fines.userId, member.id));
    expect(memberFines).toHaveLength(2);
    expect(memberFines.find((f) => f.reason === "overdue")).toMatchObject({ amountCents: overdue, loanId: loan.id });
    expect(memberFines.find((f) => f.reason === "lost")).toMatchObject({
      amountCents: lib.lostItemFeeCents,
      note: copy!.barcode,
      loanId: loan.id,
    });
    expect(res).toMatchObject({
      feeCents: overdue + lib.lostItemFeeCents,
      overdueCents: overdue,
      currency: lib.currency,
    });
    expect(await getBalance(db, member.id)).toBe(overdue + lib.lostItemFeeCents);
    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) })).toMatchObject({
      status: "expired",
      closeReason: "lost",
    });
    expect((await db.query.copies.findFirst({ where: eq(copies.id, loan.copyId) }))?.status).toBe("lost");
    expect((await db.query.loans.findFirst({ where: eq(loans.id, loan.id) }))?.returnedAt).toBeInstanceOf(Date);
  });

  it("marking a lost loan on time charges only the lost-item fee", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 2);
    const loan = await makeLoan(db, book.id, member.id, 3);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });

    const res = await markLoanLost({ loanId: loan.id, actorId: librarian.id });

    const memberFines = await db.select().from(fines).where(eq(fines.userId, member.id));
    expect(memberFines).toMatchObject([{ reason: "lost", amountCents: lib.lostItemFeeCents }]);
    expect(res).toMatchObject({ feeCents: lib.lostItemFeeCents, overdueCents: 0 });
    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) })).toMatchObject({
      status: "expired",
      closeReason: "lost",
    });
  });

  it("marking a lost loan with fines off charges nothing and still closes the request", async () => {
    await db
      .update(libraries)
      .set({ finePerDayCents: 0, lostItemFeeCents: 0 })
      .where(eq(libraries.id, lib.id));
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 2);
    const loan = await makeLoan(db, book.id, member.id, -5);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });

    const res = await markLoanLost({ loanId: loan.id, actorId: librarian.id });

    expect(await db.select().from(fines)).toHaveLength(0);
    expect(res).toMatchObject({ feeCents: 0, overdueCents: 0 });
    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) })).toMatchObject({
      status: "expired",
      closeReason: "lost",
    });
  });
});

describe("renewing", () => {
  it("extends the due date by the loan period, at most maxRenewals times", async () => {
    const member = await makeUser(db);
    const loan = await makeLoan(db, (await makeBook(db)).id, member.id, 5);

    const first = await renewLoan({ loanId: loan.id, actorId: member.id, isStaff: false });
    expect(first.dueAt.getTime() - loan.dueAt.getTime()).toBe(lib.loanDays * DAY);

    await renewLoan({ loanId: loan.id, actorId: member.id, isStaff: false });
    await expect(renewLoan({ loanId: loan.id, actorId: member.id, isStaff: false })).rejects.toThrow(/already been renewed/);
  });

  it("counts an overdue renewal from today, not from the old due date", async () => {
    const member = await makeUser(db);
    const loan = await makeLoan(db, (await makeBook(db)).id, member.id, -4);

    const before = Date.now();
    const { dueAt } = await renewLoan({ loanId: loan.id, actorId: member.id, isStaff: false });

    expect(dueAt.getTime()).toBeGreaterThanOrEqual(before + lib.loanDays * DAY);
  });

  it("is blocked while someone is waiting for the book", async () => {
    const [reader, waiter] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    await placeHold({ bookId: book.id, userId: waiter.id });

    await expect(renewLoan({ loanId: loan.id, actorId: reader.id, isStaff: false })).rejects.toThrow(/Someone is waiting/);
  });
});

describe("borrow-request availability claims", () => {
  it.each(["fulfilled", "withdrawn"] as const)("restores availability when a pending request is %s", async (status) => {
    const member = await makeUser(db);
    const book = await makeBook(db, 2);
    const [copy] = await db.select().from(copies).where(eq(copies.bookId, book.id));
    const [request] = await db
      .insert(borrowRequests)
      .values({ bookId: book.id, copyId: copy.id, userId: member.id, requestedDays: lib.loanDays, expiresAt: new Date(Date.now() + 60_000) })
      .returning();

    expect(await available(book.id)).toBe(1);

    await db.update(borrowRequests).set({ status }).where(eq(borrowRequests.id, request.id));

    expect(await available(book.id)).toBe(2);
  });

  it("does not subtract expired pending requests", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db);
    const [copy] = await db.select().from(copies).where(eq(copies.bookId, book.id));
    await db.insert(borrowRequests).values({
      bookId: book.id,
      copyId: copy.id,
      userId: member.id,
      requestedDays: lib.loanDays,
      expiresAt: new Date(Date.now() - 1),
    });

    expect(await available(book.id)).toBe(1);
  });

  it("a pending request subtracts availability but never promotes a waiting hold", async () => {
    const [reader, member, waiter] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 2);
    const loan = await makeLoan(db, book.id, reader.id);
    const bookCopies = await db.select().from(copies).where(eq(copies.bookId, book.id));
    const copy = bookCopies.find((candidate) => candidate.id !== loan.copyId)!;
    const hold = await makeHold(db, book.id, waiter.id, 0);
    const [request] = await db
      .insert(borrowRequests)
      .values({ bookId: book.id, copyId: copy.id, userId: member.id, requestedDays: lib.loanDays, expiresAt: new Date(Date.now() + 60_000) })
      .returning();

    expect(await available(book.id)).toBe(0);

    await db.update(borrowRequests).set({ status: "withdrawn" }).where(eq(borrowRequests.id, request.id));

    expect(await holdStatus(hold.id)).toBe("waiting");
    expect(await available(book.id)).toBe(1);
  });
});

describe("waitlist", () => {
  it("places holds without a library id and keeps queue order", async () => {
    const [reader, first, second] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    await makeLoan(db, book.id, reader.id);

    expect((await placeHold({ bookId: book.id, userId: first.id })).position).toBe(1);
    expect((await placeHold({ bookId: book.id, userId: second.id })).position).toBe(2);
  });

  it("queues members in order and reports their position", async () => {
    const [reader, first, second] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    await makeLoan(db, book.id, reader.id);

    expect((await placeHold({ bookId: book.id, userId: first.id })).position).toBe(1);
    expect((await placeHold({ bookId: book.id, userId: second.id })).position).toBe(2);
    await expect(placeHold({ bookId: book.id, userId: first.id })).rejects.toThrow(/already on the waitlist/);
    await expect(placeHold({ bookId: book.id, userId: reader.id })).rejects.toThrow(/already have this book/);
  });

  it("joining the waitlist never reserves a copy", async () => {
    const [member, other] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);

    await placeHold({ bookId: book.id, userId: member.id });

    const [hold] = await db.select().from(holds).where(eq(holds.userId, member.id));
    expect(hold.status).toBe("waiting");
    expect(await available(book.id)).toBe(1);
    const res = await borrowBook({ bookId: book.id, userId: other.id, actorId: other.id });
    expect(res.loan.userId).toBe(other.id);
  });

  it("notifies every waiting member when a copy is returned and leaves the copy borrowable", async () => {
    const [reader, first, second, stranger] = [await makeUser(db), await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const h1 = await makeHold(db, book.id, first.id, 10);
    const h2 = await makeHold(db, book.id, second.id, 5);

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    expect(await holdStatus(h1.id)).toBe("waiting");
    expect(await holdStatus(h2.id)).toBe("waiting");
    expect(await available(book.id)).toBe(1);
    for (const [member, hold] of [[first, h1], [second, h2]] as const) {
      const notes = await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, member.id), eq(notifications.kind, "hold_ready")));
      expect(notes).toMatchObject([{ href: `/books/${book.id}`, dedupeKey: `hold_available:${hold.id}:return:${loan.id}` }]);
    }
    // Nobody gets the copy before the others: a stranger can borrow it normally.
    const res = await borrowBook({ bookId: book.id, userId: stranger.id, actorId: stranger.id });
    expect(res.loan.userId).toBe(stranger.id);
  });

  it("deduplicates one availability event and notifies again for a new event", async () => {
    const [reader, waiter] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const hold = await makeHold(db, book.id, waiter.id, 5);

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });
    await notifyWaitlistAvailability(db, { bookId: book.id, eventKey: `return:${loan.id}` });

    expect(await db.select().from(notifications).where(eq(notifications.userId, waiter.id))).toHaveLength(1);

    await notifyWaitlistAvailability(db, { bookId: book.id, eventKey: "new-copy:test" });

    const notes = await db.select().from(notifications).where(eq(notifications.userId, waiter.id));
    expect(notes).toHaveLength(2);
    expect(notes.map((n) => n.dedupeKey).sort()).toEqual([`hold_available:${hold.id}:new-copy:test`, `hold_available:${hold.id}:return:${loan.id}`].sort());
  });

  it("a notified member still needs a borrow request and staff checkout", async () => {
    const [reader, waiter, staff] = [await makeUser(db), await makeUser(db), await makeUser(db, "librarian")];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    await makeHold(db, book.id, waiter.id, 5);

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    expect(await openLoans(db, book.id)).toHaveLength(0);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: waiter.id });
    expect(request.status).toBe("pending");
    expect(await openLoans(db, book.id)).toHaveLength(0);

    const res = await checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id });
    expect(res.loan.userId).toBe(waiter.id);
  });

  it("adding a copy notifies waiting members", async () => {
    const [member, staff] = [await makeUser(db), await makeUser(db, "librarian")];
    const book = await makeBook(db, 0);
    const hold = await makeHold(db, book.id, member.id, 5);

    const added = await addCopies({ bookId: book.id, count: 1, actorId: staff.id });

    const [copy] = await db.select().from(copies).where(eq(copies.barcode, added.barcodes[0]));
    const notes = await db.select().from(notifications).where(eq(notifications.userId, member.id));
    expect(notes).toMatchObject([{ kind: "hold_ready", dedupeKey: `hold_available:${hold.id}:copies:${copy.id}`, href: `/books/${book.id}` }]);
  });

  it("a legacy ready hold is display-only and blocks nobody", async () => {
    const [holder, stranger] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const hold = await makeHold(db, book.id, holder.id, 5);
    await db.update(holds).set({ status: "ready", readyAt: new Date(), expiresAt: new Date(Date.now() + DAY) }).where(eq(holds.id, hold.id));

    expect(await available(book.id)).toBe(1);
    const res = await borrowBook({ bookId: book.id, userId: stranger.id, actorId: stranger.id });
    expect(res.loan.userId).toBe(stranger.id);
    expect(await holdStatus(hold.id)).toBe("ready");
  });

  it("cancelling a hold does not promote another member", async () => {
    const [first, second] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const h1 = await makeHold(db, book.id, first.id, 10);
    const h2 = await makeHold(db, book.id, second.id, 5);

    await expect(cancelHold({ holdId: h1.id, actorId: second.id, isStaff: false })).rejects.toThrow(/your own holds/);
    await cancelHold({ holdId: h1.id, actorId: first.id, isStaff: false });

    expect(await holdStatus(h1.id)).toBe("cancelled");
    expect(await holdStatus(h2.id)).toBe("waiting");
  });

  it("staff checkout closes the member's waitlist entry for the book", async () => {
    const [member, staff] = [await makeUser(db, "member"), await makeUser(db, "librarian")];
    const book = await makeBook(db, 1);
    await placeHold({ bookId: book.id, userId: member.id });

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id });

    expect(res.loan.userId).toBe(member.id);
    const [hold] = await db.select().from(holds).where(eq(holds.userId, member.id));
    expect(hold.status).toBe("fulfilled");
  });

  it("checkoutBorrowRequest closes the member's waitlist entry for the book", async () => {
    const [member, staff] = [await makeUser(db, "member"), await makeUser(db, "librarian")];
    const book = await makeBook(db, 1);
    await placeHold({ bookId: book.id, userId: member.id });
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    const res = await checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id });

    expect(res.loan.userId).toBe(member.id);
    const [hold] = await db.select().from(holds).where(eq(holds.userId, member.id));
    expect(hold.status).toBe("fulfilled");
  });

  it("availability notification creates neither a borrow request nor a loan", async () => {
    const [reader, waiter] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    await makeHold(db, book.id, waiter.id, 5);

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    expect(await db.select().from(borrowRequests).where(eq(borrowRequests.userId, waiter.id))).toHaveLength(0);
    expect(await openLoans(db, book.id)).toHaveLength(0);
    const notes = await db.select().from(notifications).where(eq(notifications.userId, waiter.id));
    expect(notes).toHaveLength(1);
  });

  it("restored copy notifies waiting members", async () => {
    const [member, staff] = [await makeUser(db), await makeUser(db, "librarian")];
    const book = await makeBook(db, 1);
    const hold = await makeHold(db, book.id, member.id, 5);
    const [copy] = await db.select().from(copies).where(eq(copies.bookId, book.id));

    await updateCopy({ copyId: copy!.id, status: "lost", actorId: staff.id });
    await updateCopy({ copyId: copy!.id, status: "active", actorId: staff.id });

    const notes = await db.select().from(notifications).where(eq(notifications.userId, member.id));
    expect(notes).toMatchObject([{ kind: "hold_ready", dedupeKey: `hold_available:${hold.id}:copy:${copy!.id}:restored`, href: `/books/${book.id}` }]);
  });

  it("withdrawing a borrow request notifies waiting members", async () => {
    const [reader, member, waiter] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const copy = await db.query.copies.findFirst({ where: eq(copies.bookId, book.id) });
    const hold = await makeHold(db, book.id, waiter.id, 5);
    const [request] = await db
      .insert(borrowRequests)
      .values({ bookId: book.id, copyId: copy!.id, userId: member.id, requestedDays: lib.loanDays, expiresAt: new Date(Date.now() + 60_000) })
      .returning();

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });
    await withdrawBorrowRequest(db, { requestId: request.id, actorId: member.id, isStaff: false });

    const notes = await db.select().from(notifications).where(eq(notifications.userId, waiter.id));
    expect(notes).toMatchObject([{ dedupeKey: `hold_available:${hold.id}:request:${request.id}:released` }]);
  });

  it("expiring a borrow request notifies waiting members once the copy is free", async () => {
    const [reader, member, waiter] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const copy = await db.query.copies.findFirst({ where: eq(copies.bookId, book.id) });
    const hold = await makeHold(db, book.id, waiter.id, 5);
    const [request] = await db
      .insert(borrowRequests)
      .values({ bookId: book.id, copyId: copy!.id, userId: member.id, requestedDays: lib.loanDays, expiresAt: new Date(Date.now() - 1) })
      .returning();

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    const expired = await expireLapsedRequests(db);
    expect(expired).toBe(1);

    const notes = await db.select().from(notifications).where(eq(notifications.userId, waiter.id));
    expect(notes.map((n) => n.dedupeKey).sort()).toEqual([
      `hold_available:${hold.id}:return:${loan.id}`,
      `hold_available:${hold.id}:request:${request.id}:released`,
    ].sort());
  });

  it("concurrent same availability event deduplicates notifications", async () => {
    const [reader, waiter] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    await makeHold(db, book.id, waiter.id, 5);

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });
    await Promise.all([
      notifyWaitlistAvailability(db, { bookId: book.id, eventKey: `return:${loan.id}` }),
      notifyWaitlistAvailability(db, { bookId: book.id, eventKey: `return:${loan.id}` }),
    ]);

    const notes = await db.select().from(notifications).where(eq(notifications.userId, waiter.id));
    expect(notes).toHaveLength(1);
  });

  it("ineligible account with null role is not notified", async () => {
    const [reader, ineligible] = [await makeUser(db), await makeUser(db, null)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    await makeHold(db, book.id, ineligible.id, 5);

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    const notes = await db.select().from(notifications).where(eq(notifications.userId, ineligible.id));
    expect(notes).toHaveLength(0);
  });

  it("expired unswept request does not block a new request or copy claim", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1);
    const [copy] = await db.select().from(copies).where(eq(copies.bookId, book.id));
    await db.insert(borrowRequests).values({
      bookId: book.id,
      copyId: copy.id,
      userId: member.id,
      requestedDays: lib.loanDays,
      expiresAt: new Date(Date.now() - 1),
    });

    // Availability ignores the expired claim.
    expect(await available(book.id)).toBe(1);
    // Creating a new request is allowed despite the expired pending row.
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    expect(request.status).toBe("pending");
  });

  it("availableOnly search ignores legacy ready holds", async () => {
    const [holder] = [await makeUser(db)];
    const book = await makeBook(db, 1);
    await makeHold(db, book.id, holder.id, 5);
    await db.update(holds).set({ status: "ready", readyAt: new Date(), expiresAt: new Date(Date.now() + DAY) }).where(eq(holds.bookId, book.id));

    const books = await searchBooks({ q: "", sort: "title", availableOnly: true });
    expect(books.find((b) => b.id === book.id)?.available).toBe(1);
  });

  it("legacy ready hold does not block borrow-request checkout", async () => {
    const [holder, staff] = [await makeUser(db), await makeUser(db, "librarian")];
    const book = await makeBook(db, 1);
    await makeHold(db, book.id, holder.id, 5);
    await db.update(holds).set({ status: "ready", readyAt: new Date(), expiresAt: new Date(Date.now() + DAY) }).where(eq(holds.bookId, book.id));

    const request = await createBorrowRequest(db, { bookId: book.id, userId: holder.id });
    const res = await checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id });
    expect(res.loan.userId).toBe(holder.id);
  });
});

describe("public catalogue", () => {
  it("shows a book's availability and reviews without any member data", async () => {
    const { getPublicBook } = await import("@/lib/public-catalog");
    const member = await makeUser(db, "member", "Secret Reader");
    const book = await makeBook(db, 1, "Public Book");
    const loan = await makeLoan(db, book.id, member.id, 5);
    await db.insert(reviews).values({ bookId: book.id, userId: member.id, rating: 4, body: "Lovely." });

    const data = await getPublicBook(book.id);

    expect(data).toMatchObject({ book: { title: "Public Book", available: 0, totalCopies: 1 }, library: { id: lib.id } });
    expect(data!.nextDue?.getTime()).toBe(loan.dueAt.getTime());
    expect(data!.reviews).toEqual([expect.objectContaining({ rating: 4, body: "Lovely." })]);
    const json = JSON.stringify(data);
    expect(json).not.toContain("Secret Reader");
    expect(json).not.toContain(member.email);
    expect(json).not.toContain(member.id);
    expect(await getPublicBook("not-a-uuid")).toBeNull();
  });

  it("gets the single earliest library settings row", async () => {
    await makeLibrary(db, { slug: "second-branch" });
    const { getLibrarySettings } = await import("@/lib/settings");
    expect((await getLibrarySettings(db))?.id).toBe(lib.id);
  });

  it("updates settings without a tenant context on the authorized user", async () => {
    const admin = await makeUser(db, "admin");
    vi.mocked(authorize).mockResolvedValue({
      id: admin.id,
      name: admin.name ?? admin.email,
      email: admin.email,
      image: null,
      role: "admin",
    } as unknown as CurrentUser);

    const result = await updateLibrarySettings({
      name: "Updated Library",
      tagline: "Single settings row",
      loanDays: 21,
      maxLoans: 4,
      maxRenewals: 1,
      holdPickupDays: 5,
      finePerDay: 25,
      fineGraceDays: 2,
      maxFine: 12,
      lostItemFee: 25,
      blockAt: 6,
      currency: "INR",
    });

    expect(result.ok).toBe(true);
    expect(await db.query.libraries.findFirst({ where: eq(libraries.id, lib.id) })).toMatchObject({
      name: "Updated Library",
      loanDays: 21,
      finePerDayCents: 2500,
    });
  });
});

describe("reminders", () => {
  it("creates due-soon and overdue reminders once, however often the job runs", async () => {
    const member = await makeUser(db);
    const dueSoon = await makeLoan(db, (await makeBook(db, 1, "Due Soon")).id, member.id, 1);
    await makeLoan(db, (await makeBook(db, 1, "Way Late")).id, member.id, -9);
    await makeLoan(db, (await makeBook(db, 1, "Far Off")).id, member.id, 10);

    const first = await generateReminders(db);
    const again = await generateReminders(db);

    expect(first.created).toBe(2);
    expect(again.created).toBe(0);
    const rows = await db.query.notifications.findMany({ where: eq(notifications.userId, member.id) });
    expect(rows.map((n) => n.kind).sort()).toEqual(["due_soon", "overdue"]);
    expect(rows.find((n) => n.kind === "overdue")?.title).toBe("“Way Late” is 9 days overdue");
    expect(rows.find((n) => n.kind === "due_soon")?.dedupeKey).toContain(dueSoon.id);
  });
});

describe("demo seed", () => {
  const rows = async (query: SQL) => {
    const res = await db.execute(query);
    return (Array.isArray(res) ? res : (res as unknown as { rows: unknown[] }).rows) as unknown[];
  };

  it("builds one library with consistent data, and resets to the same state", async () => {
    const { seedDemo } = await import("@/demo/seed");
    await seedDemo(db);
    await seedDemo(db);

    expect(await rows(sql`select id from libraries`)).toHaveLength(1);
    expect(await rows(sql`select copy_id from loans where returned_at is null group by copy_id having count(*) > 1`)).toHaveLength(0);
    expect(await rows(sql`select l.id from loans l join copies c on c.id = l.copy_id where l.returned_at is null and c.status <> 'active'`)).toHaveLength(0);
    expect(await rows(sql`select l.id from loans l join copies c on c.id = l.copy_id where c.book_id <> l.book_id`)).toHaveLength(0);
  });

  it("removes non-demo accounts on reset and keeps the demo accounts' ids", async () => {
    const { seedDemo } = await import("@/demo/seed");
    const { DEMO_LOGINS } = await import("@/demo/users");
    await seedDemo(db);
    const demoIds = await rows(sql`select id from users where is_demo order by email`);
    await makeUser(db, "admin"); // e.g. someone an admin added during the day

    await seedDemo(db);
    expect(await rows(sql`select id from users where not is_demo`)).toHaveLength(0);
    expect(await rows(sql`select id from users where is_demo order by email`)).toEqual(demoIds);
    for (const email of Object.values(DEMO_LOGINS)) {
      expect(await rows(sql`select id from users where email = ${email} and role is not null`)).not.toHaveLength(0);
    }
  });

  it("feeds the dashboard and reports", async () => {
    const { seedDemo } = await import("@/demo/seed");
    const { getLibraryStats, getReport, getLoanRows, getFineRows } = await import("@/lib/stats");
    await seedDemo(db);
    const now = new Date();
    const expectedOverdue = await db.query.loans.findMany({
      where: and(isNull(loans.returnedAt), lt(loans.dueAt, now)),
    });
    const stats = await getLibraryStats();
    expect(stats).toMatchObject({ titles: 40, onLoan: 8, overdue: expectedOverdue.length });

    for (const days of [30, 90, 365] as const) {
      const report = await getReport(days);
      expect(report.summary.loans).toBeGreaterThan(0);
      expect(report.periods.reduce((s, p) => s + p.loans, 0)).toBe(report.summary.loans);
      expect(report.summary.finesOutstanding).toBeGreaterThan(0);
    }
    expect((await getLoanRows(90)).length).toBe((await getReport(90)).summary.loans);
    expect((await getFineRows(365)).length).toBeGreaterThan(0);
  });
});

describe("staff checkout without a request", () => {
  it("staff can check out a free copy to a member with no request", async () => {
    const member = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "No Request Checkout");

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id });

    expect(res.loan).toMatchObject({ bookId: book.id, userId: member.id, issuedById: staff.id });
    expect(res.loan.dueAt.getTime() - res.loan.borrowedAt.getTime()).toBe(lib.loanDays * DAY);
    expect(await db.select().from(borrowRequests)).toHaveLength(0);
  });

  it("staff can check out a book to a member with a ready hold for that member", async () => {
    const member = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Ready Hold Checkout");
    const [hold] = await db
      .insert(holds)
      .values({
        bookId: book.id,
        userId: member.id,
        status: "ready",
        readyAt: new Date(),
        expiresAt: new Date(Date.now() + DAY),
      })
      .returning();

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id });

    expect(res.loan).toMatchObject({ userId: member.id, issuedById: staff.id });
    expect((await db.query.holds.findFirst({ where: eq(holds.id, hold.id) }))?.status).toBe("fulfilled");
  });

  it("staff checkout refuses when all copies are claimed by another member's pending request", async () => {
    const member = await makeUser(db, "member");
    const other = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Claimed By Other Book");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: other.id });

    await expect(borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id })).rejects.toMatchObject({
      key: "errors.reservedForOthers",
    });
    expect(await db.select().from(loans)).toHaveLength(0);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, request.id) })).toMatchObject({
      status: "pending",
    });
  });

  it("staff checkout skips the copy claimed by another member's pending request", async () => {
    const member = await makeUser(db, "member");
    const other = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 2, "Two Copy Claim Book");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: other.id });
    const copiesInBook = await db.select().from(copies).where(eq(copies.bookId, book.id));
    const unclaimed = copiesInBook.find((c) => c.id !== request.copyId)!;

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id });

    expect(res.loan.copyId).toBe(unclaimed.id);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, request.id) })).toMatchObject({
      status: "pending",
    });
  });

  it("staff checkout ignores another member's ready hold", async () => {
    const member = await makeUser(db, "member");
    const other = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Other Hold Book");
    await db.insert(holds).values({
      bookId: book.id,
      userId: other.id,
      status: "ready",
      readyAt: new Date(),
      expiresAt: new Date(Date.now() + DAY),
    });

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id });

    expect(res.loan.userId).toBe(member.id);
  });
});

describe("borrowing requests close on borrow", () => {
  it("self-borrow of a claimed copy fulfils the request and uses the claimed copy", async () => {
    const member = await makeUser(db, "member");
    const book = await makeBook(db, 2, "Claimed Book");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: member.id });

    expect(res.loan.copyId).toBe(request.copyId);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, request.id) })).toMatchObject({ status: "fulfilled" });
  });

  it("direct staff issue closes a pending request on the same book", async () => {
    const member = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Staff Issue Book");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id });

    expect(res.loan.copyId).toBe(request.copyId);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, request.id) })).toMatchObject({
      status: "fulfilled",
      closedById: staff.id,
    });
  });

  it("direct borrow is unchanged when there is no request", async () => {
    const member = await makeUser(db, "member");
    const book = await makeBook(db, 1, "No Request Book");

    const res = await borrowBook({ bookId: book.id, userId: member.id, actorId: member.id });

    expect(await db.query.borrowRequests.findMany()).toHaveLength(0);
    expect(res.loan.copyId).toBeTruthy();
  });
});

describe("catalogue search", () => {
  const addBook = (fields: Partial<typeof booksTable.$inferInsert>) =>
    db
      .insert(booksTable)
      .values({ title: "Untitled", author: "Unknown", ...fields })
      .returning()
      .then((rows) => rows[0]);

  it("finds an ISBN in any field, in any form, with or without hyphens", async () => {
    const dune = await addBook({ title: "Dune", author: "Frank Herbert", isbn: "9780441013593" });
    const odyssey = await addBook({ title: "The Odyssey", author: "Homer", isbn: "0140449132" });
    // Digits inside a description must not hijack an ISBN lookup.
    await addBook({ title: "Library Handbook", author: "Staff", description: "Cataloguing tips for ISBN 9780441013593." });

    for (const q of ["9780441013593", "978-0-441-01359-3", "0441013597", "ISBN 978-0-441-01359-3"]) {
      expect((await searchBooks({ q })).map((b) => b.id)).toEqual([dune.id]);
    }
    for (const q of ["9780140449136", "0-140-44913-2", "0140449132"]) {
      expect((await searchBooks({ q })).map((b) => b.id)).toEqual([odyssey.id]);
    }
    expect((await searchBooks({ q: "044101", field: "isbn" })).map((b) => b.id)).toEqual([dune.id]);
  });

  it("ranks exact title matches before prefix and contains matches", async () => {
    const dune = await addBook({ title: "Dune", author: "Frank Herbert" });
    const messiah = await addBook({ title: "Dune Messiah", author: "Frank Herbert" });
    const guide = await addBook({ title: "A Guide to Dune", author: "Someone Else" });

    expect((await searchBooks({ q: "Dune" })).map((b) => b.id)).toEqual([dune.id, messiah.id, guide.id]);
  });

  it("prefers English, Marathi and Hindi editions inside the same relevance bucket", async () => {
    const exactFrench = await addBook({ title: "Dune", author: "Frank Herbert", language: "French" });
    const marathi = await addBook({ title: "Zebra Dune", author: "Writer C", language: "Marathi" });
    const english = await addBook({ title: "Alpha Dune", author: "Writer A", language: "en" });
    const french = await addBook({ title: "Beta Dune", author: "Writer B", language: "French" });

    // Exact title still wins despite its language; then preferred languages, then alphabetical.
    expect((await searchBooks({ q: "Dune" })).map((b) => b.id)).toEqual([
      exactFrench.id,
      english.id,
      marathi.id,
      french.id,
    ]);
  });

  it("filters by language across stored spellings and searches language in all fields", async () => {
    const englishName = await addBook({ title: "A Book", author: "x", language: "English" });
    const englishCode = await addBook({ title: "B Book", author: "x", language: "en" });
    const marathi = await addBook({ title: "C Book", author: "x", language: "Marathi" });
    const hindi = await addBook({ title: "D Book", author: "x", language: "hin" });
    const french = await addBook({ title: "E Book", author: "x", language: "French" });

    const ids = (rows: Awaited<ReturnType<typeof searchBooks>>) => rows.map((b) => b.id).sort();
    expect(ids(await searchBooks({ language: "en" }))).toEqual([englishName.id, englishCode.id].sort());
    expect(ids(await searchBooks({ language: "mr" }))).toEqual([marathi.id]);
    expect(ids(await searchBooks({ language: "hi" }))).toEqual([hindi.id]);
    expect(ids(await searchBooks({ language: "other" }))).toEqual([french.id]);
    expect(ids(await searchBooks({ q: "english" }))).toEqual([englishName.id]);
    expect(ids(await searchBooks({ q: "marathi" }))).toEqual([marathi.id]);
  });
});
