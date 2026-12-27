import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, borrowRequests, copies, fines, holds, loans, libraries, notifications } from "@/lib/db/schema";
import { LibraryError } from "@/lib/library";
import { createTestDb, makeBook, makeHold, makeLibrary, makeLoan, makeUser, resetDb, DAY } from "./helpers/db";
import { REQUEST_TTL_MS, cancelOrphanedRequests, claimableCopy, checkoutBorrowRequest, createBorrowRequest, isRequestLive, listMemberRequests, listPendingRequests, withdrawBorrowRequest } from "@/lib/borrow-requests";

const TIMEOUT = 60_000;
let db: DB;
let library: Awaited<ReturnType<typeof makeLibrary>>;

beforeAll(async () => {
  db = await createTestDb();
}, TIMEOUT);

beforeEach(async () => {
  await resetDb(db);
  library = await makeLibrary(db);
});

describe("borrow requests", () => {
  it("creates a pending request claiming the first free copy by barcode", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 2);
    const copiesForBook = await db.select().from(copies).where(eq(copies.bookId, book.id)).orderBy(asc(copies.barcode));
    const now = new Date();

    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    expect(request.status).toBe("pending");
    expect(request.copyId).toBe(copiesForBook[0].id);
    expect(request.requestedDays).toBe(library.loanDays);
    expect(request.expiresAt.getTime()).toBe(request.createdAt.getTime() + REQUEST_TTL_MS);
    expect(request.createdAt.getTime()).toBeGreaterThanOrEqual(now.getTime());
  }, TIMEOUT);

  it("ignores ready holds when claiming a free copy", async () => {
    const [borrower, holder, requester] = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);
    const book = await makeBook(db, 3);
    const copiesForBook = await db.select().from(copies).where(eq(copies.bookId, book.id)).orderBy(asc(copies.barcode));
    const loan = await makeLoan(db, book.id, borrower.id);
    const readyHold = await makeHold(db, book.id, holder.id, 0);
    await db.update(holds).set({ status: "ready" }).where(eq(holds.id, readyHold.id));
    await db.insert(borrowRequests).values({
      bookId: book.id,
      copyId: copiesForBook.find((copy) => copy.id !== loan.copyId)!.id,
      userId: holder.id,
      requestedDays: library.loanDays,
      expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
    });

    const request = await createBorrowRequest(db, { bookId: book.id, userId: requester.id });

    expect(request.status).toBe("pending");
    expect(await db.select().from(borrowRequests).where(eq(borrowRequests.bookId, book.id))).toHaveLength(2);
  }, TIMEOUT);

  it("refuses when every copy is on loan or already claimed", async () => {
    const [borrower, claimant, requester] = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);
    const book = await makeBook(db, 2);
    const copiesForBook = await db.select().from(copies).where(eq(copies.bookId, book.id)).orderBy(asc(copies.barcode));
    const loan = await makeLoan(db, book.id, borrower.id);
    await db.insert(borrowRequests).values({
      bookId: book.id,
      copyId: copiesForBook.find((copy) => copy.id !== loan.copyId)!.id,
      userId: claimant.id,
      requestedDays: library.loanDays,
      expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
    });

    await expect(createBorrowRequest(db, { bookId: book.id, userId: requester.id })).rejects.toThrow();
  }, TIMEOUT);

  it("refuses a second pending request for the same book by the same member", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 2);
    await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    await expect(createBorrowRequest(db, { bookId: book.id, userId: member.id })).rejects.toThrow();
    expect(await db.select().from(borrowRequests).where(eq(borrowRequests.bookId, book.id))).toHaveLength(1);
  }, TIMEOUT);

  it("serializes concurrent claims so only one request can claim the last copy", async () => {
    const [first, second] = await Promise.all([makeUser(db), makeUser(db)]);
    const book = await makeBook(db, 1);

    const results = await Promise.allSettled([
      createBorrowRequest(db, { bookId: book.id, userId: first.id }),
      createBorrowRequest(db, { bookId: book.id, userId: second.id }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(borrowRequests).where(eq(borrowRequests.bookId, book.id))).toHaveLength(1);
  }, TIMEOUT);

  it("orders pending requests by createdAt and includes claim details", async () => {
    const [firstMember, secondMember] = await Promise.all([makeUser(db), makeUser(db)]);
    const book = await makeBook(db, 2, "Ordered title");
    const [firstCopy, secondCopy] = await db.select().from(copies).where(eq(copies.bookId, book.id)).orderBy(asc(copies.barcode));
    const earlier = new Date(Date.now() - 2_000);
    const later = new Date(Date.now() - 1_000);
    const [first] = await db
      .insert(borrowRequests)
      .values({ bookId: book.id, copyId: firstCopy.id, userId: firstMember.id, requestedDays: library.loanDays, createdAt: later, expiresAt: new Date(later.getTime() + REQUEST_TTL_MS) })
      .returning();
    const [second] = await db
      .insert(borrowRequests)
      .values({ bookId: book.id, copyId: secondCopy.id, userId: secondMember.id, requestedDays: library.loanDays, createdAt: earlier, expiresAt: new Date(earlier.getTime() + REQUEST_TTL_MS) })
      .returning();

    const listed = await listPendingRequests(db);

    expect(listed.map((request) => request.id)).toEqual([second.id, first.id]);
    expect(listed[0]).toMatchObject({
      id: second.id,
      title: book.title,
      barcode: secondCopy.barcode,
      memberName: secondMember.name,
      requestedDays: library.loanDays,
      status: "pending",
      createdAt: earlier,
      expiresAt: new Date(earlier.getTime() + REQUEST_TTL_MS),
    });
  }, TIMEOUT);

  it("returns only the selected member's requests", async () => {
    const [member, other] = await Promise.all([makeUser(db), makeUser(db)]);
    const [firstBook, secondBook] = await Promise.all([makeBook(db), makeBook(db)]);
    const own = await createBorrowRequest(db, { bookId: firstBook.id, userId: member.id });
    await createBorrowRequest(db, { bookId: secondBook.id, userId: other.id });

    const listed = await listMemberRequests(db, member.id);

    expect(listed.map((request) => request.id)).toEqual([own.id]);
    expect(listed[0]).toMatchObject({ title: firstBook.title, memberName: member.name, status: "pending" });
  }, TIMEOUT);

  it("reports requests not live after their expiry time", () => {
    const expiresAt = new Date("2026-12-21T12:30:00.000Z");
    const request = { expiresAt };

    expect(isRequestLive(request, new Date(expiresAt.getTime() - 1))).toBe(true);
    expect(isRequestLive(request, expiresAt)).toBe(false);
    expect(isRequestLive(request, new Date(expiresAt.getTime() + 1))).toBe(false);
  });

  it("returns null when no copy is claimable", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db);
    await makeLoan(db, book.id, member.id);

    await expect(claimableCopy(db, book.id)).resolves.toBeNull();
  }, TIMEOUT);

  it("does not claim inactive copies", async () => {
    const book = await makeBook(db);
    const [copy] = await db.select().from(copies).where(eq(copies.bookId, book.id));
    await db.update(copies).set({ status: "withdrawn" }).where(eq(copies.id, copy.id));

    await expect(claimableCopy(db, book.id)).resolves.toBeNull();
  }, TIMEOUT);

  it("checkout creates one loan dated from checkout", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db, 2, "Checkout title");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    const [claimedCopy] = await db.select().from(copies).where(eq(copies.id, request.copyId));
    const checkoutStarted = new Date();

    const result = await checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id });

    expect(result.loan.borrowedAt.getTime()).toBeGreaterThanOrEqual(checkoutStarted.getTime());
    expect(result.loan.dueAt.getTime()).toBe(result.loan.borrowedAt.getTime() + request.requestedDays * DAY);
    expect(result.loan.issuedById).toBe(staff.id);
    expect(result.loan.copyId).toBe(request.copyId);
    expect(result).toMatchObject({ barcode: claimedCopy.barcode, title: book.title, memberName: member.name });
    expect((await db.select().from(borrowRequests).where(eq(borrowRequests.id, request.id)))[0].status).toBe("fulfilled");
    const [entry] = await db.select().from(activity).where(eq(activity.action, "loan.request.fulfilled"));
    expect(entry).toMatchObject({
      actorId: staff.id,
      bookId: book.id,
      subjectUserId: member.id,
      message: `${member.name} checked out “${book.title}” (${claimedCopy.barcode}) after requesting it`,
      i18n: { key: "loan.request.fulfilled", params: { member: member.name, title: book.title, barcode: claimedCopy.barcode } },
    });
  }, TIMEOUT);

  it("concurrent checkout yields one loan", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    const results = await Promise.allSettled([
      checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id }),
      checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await db.select().from(loans).where(eq(loans.bookId, book.id))).toHaveLength(1);
    expect(await db.select().from(borrowRequests).where(and(eq(borrowRequests.id, request.id), eq(borrowRequests.status, "fulfilled")))).toHaveLength(1);
  }, TIMEOUT);

  it("refuses a lapsed request", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await db.update(borrowRequests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(borrowRequests.id, request.id));

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toBeInstanceOf(LibraryError);
    expect(await db.select().from(loans).where(eq(loans.bookId, book.id))).toHaveLength(0);
  }, TIMEOUT);

  it("refuses when the claimed copy is no longer free", async () => {
    const [member, borrower, staff] = await Promise.all([makeUser(db), makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await makeLoan(db, book.id, borrower.id);

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toBeInstanceOf(LibraryError);
    expect((await db.select().from(borrowRequests).where(eq(borrowRequests.id, request.id)))[0].status).toBe("pending");
    expect(await db.select().from(loans).where(eq(loans.bookId, book.id))).toHaveLength(1);
  }, TIMEOUT);

  it("checks out the claimed copy even when another member has a ready hold", async () => {
    const [member, holder, staff] = await Promise.all([makeUser(db), makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db, 2);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    const hold = await makeHold(db, book.id, holder.id, 0);
    await db.update(holds).set({ status: "ready" }).where(eq(holds.id, hold.id));

    const res = await checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id });

    expect(res.loan.userId).toBe(member.id);
    expect((await db.select().from(borrowRequests).where(eq(borrowRequests.id, request.id)))[0].status).toBe("fulfilled");
  }, TIMEOUT);

  it("refuses a member blocked by fines", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await db.insert(fines).values({ userId: member.id, amountCents: library.blockAtCents, reason: "damaged" });

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toMatchObject({ key: "errors.finesBlock" });
    expect(await db.select().from(loans).where(eq(loans.bookId, book.id))).toHaveLength(0);
  }, TIMEOUT);

  it("refuses a member who reached the loan limit", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const [existingBook, requestedBook] = await Promise.all([makeBook(db), makeBook(db)]);
    await db.update(libraries).set({ maxLoans: 1 }).where(eq(libraries.id, library.id));
    await makeLoan(db, existingBook.id, member.id);
    const request = await createBorrowRequest(db, { bookId: requestedBook.id, userId: member.id });

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toMatchObject({ key: "errors.loanLimit" });
    expect(await db.select().from(loans).where(eq(loans.bookId, requestedBook.id))).toHaveLength(0);
  }, TIMEOUT);

  it("refuses a request that is no longer pending", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await db.update(borrowRequests).set({ status: "withdrawn" }).where(eq(borrowRequests.id, request.id));

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toBeInstanceOf(LibraryError);
    expect(await db.select().from(loans).where(eq(loans.bookId, book.id))).toHaveLength(0);
  }, TIMEOUT);

  it("refuses a request for a user without a member role", async () => {
    const [outsider, staff] = await Promise.all([makeUser(db, null), makeUser(db, "librarian")]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: outsider.id });

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toMatchObject({ key: "errors.notMember" });
  }, TIMEOUT);

  it("refuses a request when member already has the same book", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db, 2);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    const allCopies = await db.select().from(copies).where(eq(copies.bookId, book.id));
    const otherCopy = allCopies.find((copy) => copy.id !== request.copyId)!;
    await db.insert(loans).values({ bookId: book.id, copyId: otherCopy.id, userId: member.id, borrowedAt: new Date(), dueAt: new Date(Date.now() + DAY) });

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toMatchObject({ key: "errors.memberHasIt" });
  }, TIMEOUT);

  it("refuses a request while member has an overdue loan", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const [overdueBook, requestedBook] = await Promise.all([makeBook(db), makeBook(db)]);
    await makeLoan(db, overdueBook.id, member.id, -1);
    const request = await createBorrowRequest(db, { bookId: requestedBook.id, userId: member.id });

    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: staff.id })).rejects.toMatchObject({ key: "errors.overdueFirst" });
  }, TIMEOUT);

  it("member can withdraw their own pending request", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    await withdrawBorrowRequest(db, { requestId: request.id, actorId: member.id, isStaff: false });

    const [withdrawn] = await db.select().from(borrowRequests).where(eq(borrowRequests.id, request.id));
    expect(withdrawn).toMatchObject({ status: "withdrawn", closedById: member.id, closeReason: null });
    expect(withdrawn.closedAt).toBeInstanceOf(Date);
    const [entry] = await db.select().from(activity).where(eq(activity.action, "loan.request.withdrawn"));
    expect(entry).toMatchObject({
      actorId: member.id,
      bookId: book.id,
      subjectUserId: member.id,
      i18n: { key: "loan.request.withdrawn", params: { member: member.name, title: book.title } },
    });
    const [notification] = await db.select().from(notifications).where(eq(notifications.userId, member.id));
    expect(notification).toMatchObject({
      kind: "request_withdrawn",
      dedupeKey: `borrow_request:${request.id}:withdrawn`,
      i18n: {
        title: { key: "notify.requestWithdrawn.title", params: { title: book.title } },
        body: { key: "notify.requestWithdrawn.body", params: { title: book.title } },
      },
    });
    await expect(checkoutBorrowRequest(db, { requestId: request.id, actorId: member.id })).rejects.toBeInstanceOf(LibraryError);
    expect(await db.select().from(loans).where(eq(loans.bookId, book.id))).toHaveLength(0);
  }, TIMEOUT);

  it("staff can withdraw any pending request", async () => {
    const [member, staff] = await Promise.all([makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    await withdrawBorrowRequest(db, { requestId: request.id, actorId: staff.id, isStaff: true });

    const [withdrawn] = await db.select().from(borrowRequests).where(eq(borrowRequests.id, request.id));
    expect(withdrawn).toMatchObject({ status: "withdrawn", closedById: staff.id });
    const [entry] = await db.select().from(activity).where(eq(activity.action, "loan.request.withdrawn"));
    expect(entry?.actorId).toBe(staff.id);
    expect(await db.select().from(notifications).where(eq(notifications.userId, member.id))).toHaveLength(1);
  }, TIMEOUT);

  it("rejects another member withdrawing a request", async () => {
    const [member, other] = await Promise.all([makeUser(db), makeUser(db)]);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    await expect(withdrawBorrowRequest(db, { requestId: request.id, actorId: other.id, isStaff: false })).rejects.toMatchObject({ key: "errors.noPermission" });
    expect((await db.select().from(borrowRequests).where(eq(borrowRequests.id, request.id)))[0].status).toBe("pending");
  }, TIMEOUT);

  it("taking the last copy expires the later orphaned request", async () => {
    const [firstMember, secondMember, staff] = await Promise.all([makeUser(db), makeUser(db), makeUser(db, "librarian")]);
    const book = await makeBook(db, 1);
    const firstRequest = await createBorrowRequest(db, { bookId: book.id, userId: firstMember.id });
    const [copy] = await db.select().from(copies).where(eq(copies.id, firstRequest.copyId));
    const [secondRequest] = await db
      .insert(borrowRequests)
      .values({ bookId: book.id, copyId: copy.id, userId: secondMember.id, requestedDays: library.loanDays, expiresAt: new Date(Date.now() + REQUEST_TTL_MS) })
      .returning();
    await db.insert(loans).values({ bookId: book.id, copyId: copy.id, userId: firstMember.id, issuedById: staff.id, borrowedAt: new Date(), dueAt: new Date(Date.now() + DAY) });
    await db.update(borrowRequests).set({ status: "fulfilled", closedById: staff.id, closedAt: new Date() }).where(eq(borrowRequests.id, firstRequest.id));

    await expect(cancelOrphanedRequests(db)).resolves.toBe(1);

    const [expired] = await db.select().from(borrowRequests).where(eq(borrowRequests.id, secondRequest.id));
    expect(expired).toMatchObject({ status: "expired", closeReason: "copy_unavailable" });
    expect(expired.closedAt).toBeInstanceOf(Date);
    const [notification] = await db.select().from(notifications).where(eq(notifications.userId, secondMember.id));
    expect(notification).toMatchObject({
      kind: "request_expired",
      dedupeKey: `borrow_request:${secondRequest.id}:expired`,
      i18n: {
        title: { key: "notify.requestExpired.title", params: { title: book.title } },
        body: { key: "notify.requestExpired.body", params: { title: book.title } },
      },
    });
    const [entry] = await db.select().from(activity).where(eq(activity.action, "loan.request.expired"));
    expect(entry).toMatchObject({ bookId: book.id, subjectUserId: secondMember.id, i18n: { key: "loan.request.expired", params: { member: secondMember.name, title: book.title } } });
    await expect(cancelOrphanedRequests(db)).resolves.toBe(0);
  }, TIMEOUT);

  it("expires lapsed requests with closeReason time", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db);
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await db.update(borrowRequests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(borrowRequests.id, request.id));

    await expect(cancelOrphanedRequests(db)).resolves.toBe(1);

    expect((await db.select().from(borrowRequests).where(eq(borrowRequests.id, request.id)))[0]).toMatchObject({ status: "expired", closeReason: "time" });
  }, TIMEOUT);

  it("creates a borrow request for a book with available copies and no waitlist", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1);

    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    expect(request.status).toBe("pending");
    expect(request.bookId).toBe(book.id);
    expect(request.userId).toBe(member.id);
  }, TIMEOUT);

  it("creates a borrow request when another member has a pending request on a different copy", async () => {
    const [member, other] = await Promise.all([makeUser(db), makeUser(db)]);
    const book = await makeBook(db, 2);
    const [firstRequest] = await db
      .insert(borrowRequests)
      .values({
        bookId: book.id,
        copyId: (await db.select().from(copies).where(eq(copies.bookId, book.id))).map((c) => c.id)[0],
        userId: other.id,
        requestedDays: library.loanDays,
        expiresAt: new Date(Date.now() + REQUEST_TTL_MS),
      })
      .returning();

    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    expect(request.status).toBe("pending");
    expect(request.copyId).not.toBe(firstRequest.copyId);
  }, TIMEOUT);

  it("creates a borrow request after an expired request releases the copy", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1);
    const [copy] = await db.select().from(copies).where(eq(copies.bookId, book.id));
    await db.insert(borrowRequests).values({
      bookId: book.id,
      copyId: copy.id,
      userId: member.id,
      requestedDays: library.loanDays,
      expiresAt: new Date(Date.now() - 1),
    });

    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });

    expect(request.status).toBe("pending");
    expect(request.copyId).toBe(copy.id);
  }, TIMEOUT);
});
