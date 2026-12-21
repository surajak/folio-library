import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { borrowRequests, loans } from "@/lib/db/schema";
import { createBorrowRequest } from "@/lib/borrow-requests";
import { createTestDb, makeBook, makeLibrary, makeUser } from "./helpers/db";
import type { DB } from "@/lib/db/client";

vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: (key: string) => key, tk: (key: string) => key }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
// Mock only the session source; the real authorize/getCurrentUser gate still runs.
vi.mock("@/auth", () => ({ auth: vi.fn() }));

let db: DB;

const signInAs = async (userId: string | null) => {
  const { auth } = await import("@/auth");
  vi.mocked(auth).mockResolvedValue(userId ? ({ user: { id: userId } } as never) : (null as never));
};

beforeEach(async () => {
  vi.clearAllMocks();
  db = await createTestDb();
  await makeLibrary(db);
  vi.mocked(getDb).mockResolvedValue(db as never);
});

describe("borrowing request actions", () => {
  it("a member can request a book", async () => {
    const member = await makeUser(db, "member");
    await signInAs(member.id);
    const book = await makeBook(db, 1, "Requested Book");

    const { requestBook } = await import("@/lib/actions/borrow-requests");
    const res = await requestBook(book.id);

    expect(res.ok).toBe(true);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.userId, member.id) })).toMatchObject({
      status: "pending",
      bookId: book.id,
    });
  });

  it("a member cannot check out a request", async () => {
    const member = await makeUser(db, "member");
    const book = await makeBook(db, 1, "Guarded Book");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await signInAs(member.id);

    const { checkoutBorrowRequestAction } = await import("@/lib/actions/borrow-requests");
    const res = await checkoutBorrowRequestAction(request.id);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toBe("errors.noPermission");
    expect(await db.select().from(loans)).toHaveLength(0);
  });

  it("a member cannot withdraw another member's request", async () => {
    const owner = await makeUser(db, "member");
    const intruder = await makeUser(db, "member");
    const book = await makeBook(db, 1, "Private Book");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: owner.id });
    await signInAs(intruder.id);

    const { withdrawBorrowRequestAction } = await import("@/lib/actions/borrow-requests");
    const res = await withdrawBorrowRequestAction(request.id);

    expect(res.ok).toBe(false);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, request.id) })).toMatchObject({
      status: "pending",
    });
  });

  it("staff can check out a request", async () => {
    const member = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Staff Book");
    const request = await createBorrowRequest(db, { bookId: book.id, userId: member.id });
    await signInAs(staff.id);

    const { checkoutBorrowRequestAction } = await import("@/lib/actions/borrow-requests");
    const res = await checkoutBorrowRequestAction(request.id);

    expect(res.ok).toBe(true);
    expect(await db.query.borrowRequests.findFirst({ where: eq(borrowRequests.id, request.id) })).toMatchObject({
      status: "fulfilled",
    });
    expect(await db.select().from(loans)).toHaveLength(1);
  });

  it("an unauthenticated caller is rejected", async () => {
    await signInAs(null);
    const book = await makeBook(db, 1, "Anonymous Book");

    const { requestBook } = await import("@/lib/actions/borrow-requests");
    const res = await requestBook(book.id);

    expect(res.ok).toBe(false);
    expect(await db.select().from(borrowRequests)).toHaveLength(0);
  });
});
