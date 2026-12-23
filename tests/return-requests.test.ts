import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, copies, fines, loans, notifications, returnRequests } from "@/lib/db/schema";
import { getLibrarySettings } from "@/lib/settings";
import { createTestDb, makeBook, makeLibrary, makeLoan, makeUser, resetDb } from "./helpers/db";
import {
  RETURN_REQUEST_TTL_MS,
  cancelClosedLoanReturnRequests,
  confirmReturnRequest,
  createReturnRequest,
  expireLapsedReturnRequests,
  isReturnRequestLive,
  listMemberReturnRequests,
  listPendingReturnRequests,
  withdrawReturnRequest,
} from "@/lib/return-requests";

const TIMEOUT = 60_000;
let db: DB;

beforeAll(async () => {
  db = await createTestDb();
}, TIMEOUT);

beforeEach(async () => {
  await resetDb(db);
  await makeLibrary(db);
});

describe("return requests", () => {
  it("creates a pending request for the member's own active loan", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1, "Returned Soon");
    const loan = await makeLoan(db, book.id, member.id);
    const now = new Date();

    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });

    expect(request).toMatchObject({
      status: "pending",
      loanId: loan.id,
      bookId: book.id,
      copyId: loan.copyId,
      userId: member.id,
    });
    expect(request.expiresAt.getTime() - request.requestedAt.getTime()).toBe(RETURN_REQUEST_TTL_MS);
    expect(isReturnRequestLive(request, now)).toBe(true);
    expect((await db.query.loans.findFirst({ where: eq(loans.id, loan.id) }))?.returnedAt).toBeNull();
  }, TIMEOUT);

  it("refuses a second pending request for the same loan", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id);

    await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    await expect(createReturnRequest(db, { loanId: loan.id, userId: member.id })).rejects.toMatchObject({
      key: "errors.returnRequestPending",
    });
    expect(await db.select().from(returnRequests).where(eq(returnRequests.loanId, loan.id))).toHaveLength(1);
  }, TIMEOUT);

  it("refuses a loan owned by another member", async () => {
    const owner = await makeUser(db);
    const other = await makeUser(db);
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, owner.id);

    await expect(createReturnRequest(db, { loanId: loan.id, userId: other.id })).rejects.toMatchObject({
      key: "errors.returnOwn",
    });
    expect(await db.select().from(returnRequests)).toHaveLength(0);
  }, TIMEOUT);

  it("refuses a returned loan", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id);
    await db.update(loans).set({ returnedAt: new Date() }).where(eq(loans.id, loan.id));

    await expect(createReturnRequest(db, { loanId: loan.id, userId: member.id })).rejects.toMatchObject({
      key: "errors.alreadyReturned",
    });
    expect(await db.select().from(returnRequests)).toHaveLength(0);
  }, TIMEOUT);

  it("refuses a lost loan", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id);
    await db.update(copies).set({ status: "lost" }).where(eq(copies.id, loan.copyId));

    await expect(createReturnRequest(db, { loanId: loan.id, userId: member.id })).rejects.toMatchObject({
      key: "errors.loanLost",
    });
    expect(await db.select().from(returnRequests)).toHaveLength(0);
  }, TIMEOUT);

  it("lapsed request reads as expired in the member list and is hidden from staff", async () => {
    const member = await makeUser(db);
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id);
    const lapsed = await db
      .insert(returnRequests)
      .values({
        loanId: loan.id,
        bookId: book.id,
        copyId: loan.copyId,
        userId: member.id,
        requestedAt: new Date(Date.now() - RETURN_REQUEST_TTL_MS - 1000),
        expiresAt: new Date(Date.now() - 1000),
      })
      .returning();
    const request = lapsed[0];
    expect(isReturnRequestLive(request, new Date())).toBe(false);

    const mine = await listMemberReturnRequests(db, member.id);
    expect(mine).toHaveLength(1);
    expect(mine[0].status).toBe("expired");
    expect(await listPendingReturnRequests(db)).toEqual([]);
    expect((await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) }))?.status).toBe("pending");
  }, TIMEOUT);

  it("live request appears in both lists with member name and book title", async () => {
    const member = await makeUser(db, "member", "Asha Rao");
    const book = await makeBook(db, 1, "The Long Return");
    const loan = await makeLoan(db, book.id, member.id);

    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    const staffView = await listPendingReturnRequests(db);
    const memberView = await listMemberReturnRequests(db, member.id);

    expect(staffView).toHaveLength(1);
    expect(staffView[0]).toMatchObject({
      id: request.id,
      loanId: loan.id,
      title: "The Long Return",
      barcode: expect.any(String),
      memberName: "Asha Rao",
      status: "pending",
      requestedAt: request.requestedAt,
      expiresAt: request.expiresAt,
    });
    expect(memberView[0]).toMatchObject({ id: request.id, title: "The Long Return", status: "pending" });
  }, TIMEOUT);

  it("owner withdraws own pending request", async () => {
    const member = await makeUser(db, "member", "Asha Rao");
    const book = await makeBook(db, 1, "Withdrawn Book");
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });

    await withdrawReturnRequest(db, { requestId: request.id, actorId: member.id, isStaff: false });

    const stored = await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) });
    expect(stored).toMatchObject({ status: "withdrawn", closedById: member.id });
    expect(stored?.closedAt).toBeInstanceOf(Date);
    expect((await db.select().from(activity).where(eq(activity.action, "loan.return.withdrawn")))[0]).toMatchObject({
      actorId: member.id,
      bookId: book.id,
      subjectUserId: member.id,
      i18n: { key: "loan.return.withdrawn", params: { member: "Asha Rao", title: "Withdrawn Book" } },
    });
    const [note] = await db.select().from(notifications).where(eq(notifications.kind, "return_withdrawn"));
    expect(note).toMatchObject({
      userId: member.id,
      dedupeKey: `return_request:${request.id}:withdrawn`,
    });
  }, TIMEOUT);

  it("staff withdraws another member's pending request; another member cannot; a second withdraw is rejected", async () => {
    const owner = await makeUser(db);
    const stranger = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, owner.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: owner.id });

    await expect(
      withdrawReturnRequest(db, { requestId: request.id, actorId: stranger.id, isStaff: false }),
    ).rejects.toMatchObject({ key: "errors.noPermission" });

    await withdrawReturnRequest(db, { requestId: request.id, actorId: librarian.id, isStaff: true });
    expect((await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) }))?.status).toBe("withdrawn");

    await expect(
      withdrawReturnRequest(db, { requestId: request.id, actorId: librarian.id, isStaff: true }),
    ).rejects.toMatchObject({ key: "errors.returnRequestNotPending" });
  }, TIMEOUT);

  it("confirming marks a live pending request confirmed and records the actor", async () => {
    const member = await makeUser(db, "member", "Asha Rao");
    const librarian = await makeUser(db, "librarian", "Desk Staff");
    const book = await makeBook(db, 1, "Confirmed Return");
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });

    const res = await confirmReturnRequest(db, { requestId: request.id, actorId: librarian.id });

    expect(res.request).toMatchObject({ id: request.id, status: "confirmed", closedById: librarian.id });
    expect(res.request.closedAt).toBeInstanceOf(Date);
    expect(res.title).toBe("Confirmed Return");
    expect(res.barcode).toEqual(expect.any(String));
    expect(res.memberName).toBe("Asha Rao");
    const stored = await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) });
    expect(stored).toMatchObject({ status: "confirmed", closedById: librarian.id });
    expect((await db.select().from(activity).where(eq(activity.action, "loan.return.confirmed")))[0]).toMatchObject({
      actorId: librarian.id,
      bookId: book.id,
      subjectUserId: member.id,
      i18n: { key: "loan.return.confirmed", params: { member: "Desk Staff", borrower: "Asha Rao", title: "Confirmed Return" } },
    });
    const [note] = await db.select().from(notifications).where(eq(notifications.kind, "return_confirmed"));
    expect(note).toMatchObject({ userId: member.id, dedupeKey: `return_request:${request.id}:confirmed` });
  }, TIMEOUT);

  it("confirming a live request closes the loan and charges the overdue fine at confirmation time", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id, -3);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    const lib = (await getLibrarySettings(db))!;

    await confirmReturnRequest(db, { requestId: request.id, actorId: librarian.id });

    expect((await db.query.loans.findFirst({ where: eq(loans.id, loan.id) }))?.returnedAt).toBeInstanceOf(Date);
    const memberFines = await db.select().from(fines).where(eq(fines.userId, member.id));
    expect(memberFines).toMatchObject([{ reason: "overdue", amountCents: 3 * lib.finePerDayCents, loanId: loan.id }]);
  }, TIMEOUT);

  it("a lapsed request cannot be confirmed and stays untouched until sweep", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    await db.update(returnRequests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(returnRequests.id, request.id));

    await expect(
      confirmReturnRequest(db, { requestId: request.id, actorId: librarian.id }),
    ).rejects.toMatchObject({ key: "errors.returnRequestExpired" });
    expect((await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) }))?.status).toBe("pending");
  }, TIMEOUT);

  it("confirming after another path closed the loan marks the request expired/loan_closed", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    await db.update(loans).set({ returnedAt: new Date() }).where(eq(loans.id, loan.id));

    await expect(
      confirmReturnRequest(db, { requestId: request.id, actorId: librarian.id }),
    ).rejects.toMatchObject({ key: "errors.returnRequestExpired" });
    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) })).toMatchObject({
      status: "expired",
      closeReason: "loan_closed",
    });
  }, TIMEOUT);

  it("a second confirm is rejected", async () => {
    const member = await makeUser(db);
    const librarian = await makeUser(db, "librarian");
    const book = await makeBook(db, 1);
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });

    await confirmReturnRequest(db, { requestId: request.id, actorId: librarian.id });
    await expect(
      confirmReturnRequest(db, { requestId: request.id, actorId: librarian.id }),
    ).rejects.toMatchObject({ key: "errors.returnRequestNotPending" });
  }, TIMEOUT);

  it("expire sweep flips lapsed pending rows once and notifies once", async () => {
    const member = await makeUser(db, "member", "Asha Rao");
    const book = await makeBook(db, 1, "Lapsed Return");
    const loan = await makeLoan(db, book.id, member.id);
    const request = await createReturnRequest(db, { loanId: loan.id, userId: member.id });
    await db.update(returnRequests).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(returnRequests.id, request.id));

    expect(await expireLapsedReturnRequests(db)).toBe(1);
    expect(await expireLapsedReturnRequests(db)).toBe(0);

    const stored = await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, request.id) });
    expect(stored).toMatchObject({ status: "expired", closeReason: "time" });
    expect(await db.select().from(activity).where(eq(activity.action, "loan.return.expired"))).toHaveLength(1);
    const notes = await db.select().from(notifications).where(eq(notifications.kind, "return_expired"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ userId: member.id, dedupeKey: `return_request:${request.id}:expired` });
  }, TIMEOUT);

  it("closed-loan sweep cancels pending rows for returned loans and leaves active ones", async () => {
    const member = await makeUser(db);
    const other = await makeUser(db);
    const returnedBook = await makeBook(db, 1, "Already Back");
    const activeBook = await makeBook(db, 1, "Still Out");
    const returnedLoan = await makeLoan(db, returnedBook.id, member.id);
    const activeLoan = await makeLoan(db, activeBook.id, other.id);
    const closedRequest = await createReturnRequest(db, { loanId: returnedLoan.id, userId: member.id });
    const activeRequest = await createReturnRequest(db, { loanId: activeLoan.id, userId: other.id });
    await db.update(loans).set({ returnedAt: new Date() }).where(eq(loans.id, returnedLoan.id));

    expect(await cancelClosedLoanReturnRequests(db)).toBe(1);

    expect(await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, closedRequest.id) })).toMatchObject({
      status: "expired",
      closeReason: "loan_closed",
    });
    expect((await db.query.returnRequests.findFirst({ where: eq(returnRequests.id, activeRequest.id) }))?.status).toBe("pending");
  }, TIMEOUT);
});
