import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, copies, loans, notifications, returnRequests } from "@/lib/db/schema";
import { createTestDb, makeBook, makeLibrary, makeLoan, makeUser, resetDb } from "./helpers/db";
import {
  RETURN_REQUEST_TTL_MS,
  createReturnRequest,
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
});
