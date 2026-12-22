import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { borrowRequests, copies, fines, holds, libraries, loans, notifications, returnRequests, reviews } from "@/lib/db/schema";
import {
  addCopies,
  addFine,
  borrowBook,
  cancelHold,
  checkInByBarcode,
  getBalance,
  getBook,
  markLoanLost,
  placeHold,
  processHoldQueue,
  renewLoan,
  resolveFine,
  returnLoan,
  searchBooks,
  updateCopy,
} from "@/lib/library";
import { createBorrowRequest } from "@/lib/borrow-requests";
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

  it("new copies go straight to the waitlist", async () => {
    const [reader, waiter] = [await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    await makeLoan(db, book.id, reader.id);
    const hold = await makeHold(db, book.id, waiter.id, 5);

    await addCopies({ bookId: book.id, count: 1, actorId: null });

    expect(await holdStatus(hold.id)).toBe("ready");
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

  it("blocks hold promotion while a request is live, then promotes after withdrawal", async () => {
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

    await processHoldQueue(db, book.id);
    expect(await holdStatus(hold.id)).toBe("waiting");
    expect(await available(book.id)).toBe(0);

    await db.update(borrowRequests).set({ status: "withdrawn" }).where(eq(borrowRequests.id, request.id));
    await processHoldQueue(db, book.id);

    expect(await holdStatus(hold.id)).toBe("ready");
    expect(await available(book.id)).toBe(0);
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

  it("reserves a returned copy for the first in line, for the library's pickup window, and tells them", async () => {
    const [reader, first, second] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const h1 = await makeHold(db, book.id, first.id, 10);
    const h2 = await makeHold(db, book.id, second.id, 5);

    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    const ready = await db.query.holds.findFirst({ where: eq(holds.id, h1.id) });
    expect(ready?.status).toBe("ready");
    expect((ready!.expiresAt!.getTime() - ready!.readyAt!.getTime()) / DAY).toBe(lib.holdPickupDays);
    expect(await holdStatus(h2.id)).toBe("waiting");
    expect(await available(book.id)).toBe(0);
    const note = await db.query.notifications.findFirst({ where: and(eq(notifications.userId, first.id), eq(notifications.kind, "hold_ready")) });
    expect(note?.href).toBe(`/books/${book.id}`);
  });

  it("keeps a reserved copy for its holder only", async () => {
    const [reader, holder, stranger] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const hold = await makeHold(db, book.id, holder.id, 10);
    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    await expect(borrow(book.id, stranger.id)).rejects.toThrow(/reserved for members on the waitlist/);
    await borrow(book.id, holder.id);
    expect(await holdStatus(hold.id)).toBe("fulfilled");
  });

  it("expires reservations that were not picked up and moves to the next person", async () => {
    const [reader, first, second] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const h1 = await makeHold(db, book.id, first.id, 10);
    const h2 = await makeHold(db, book.id, second.id, 5);
    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    await db.update(holds).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(holds.id, h1.id));
    await processHoldQueue(db, book.id);

    expect(await holdStatus(h1.id)).toBe("expired");
    expect(await holdStatus(h2.id)).toBe("ready");
  });

  it("passes a reservation on when its holder cancels", async () => {
    const [reader, first, second] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, reader.id);
    const h1 = await makeHold(db, book.id, first.id, 10);
    const h2 = await makeHold(db, book.id, second.id, 5);
    await returnLoan({ loanId: loan.id, actorId: reader.id, isStaff: false });

    await expect(cancelHold({ holdId: h1.id, actorId: second.id, isStaff: false })).rejects.toThrow(/your own holds/);
    await cancelHold({ holdId: h1.id, actorId: first.id, isStaff: false });

    expect(await holdStatus(h2.id)).toBe("ready");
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
    const stats = await getLibraryStats();
    expect(stats).toMatchObject({ titles: 40, onLoan: 8, overdue: 2 });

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

  it("staff checkout refuses when all copies are free but reserved for another member's ready hold", async () => {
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

    await expect(borrowBook({ bookId: book.id, userId: member.id, actorId: staff.id })).rejects.toMatchObject({
      key: "errors.reservedForOthers",
    });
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
