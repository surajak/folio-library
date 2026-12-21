import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { borrowRequests, copies, holds } from "@/lib/db/schema";
import { createTestDb, makeBook, makeHold, makeLibrary, makeLoan, makeUser, resetDb } from "./helpers/db";
import { REQUEST_TTL_MS, claimableCopy, createBorrowRequest, isRequestLive, listMemberRequests, listPendingRequests } from "@/lib/borrow-requests";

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

  it("refuses when every copy is on loan, ready-hold-bound, or already claimed", async () => {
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

    await expect(createBorrowRequest(db, { bookId: book.id, userId: requester.id })).rejects.toThrow();
    expect(await db.select().from(borrowRequests).where(eq(borrowRequests.bookId, book.id))).toHaveLength(1);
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
});
