import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { borrowRequests, copies, loans } from "@/lib/db/schema";
import { createTestDb, makeBook, makeLibrary, makeUser } from "./helpers/db";
import type { DB } from "@/lib/db/client";

vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: (key: string) => key, tk: (key: string) => key }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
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

describe("loan action staff checkout", () => {
  it("staff can check out a book to a member with no request", async () => {
    const member = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 1, "Staff Lend Book");
    await signInAs(staff.id);

    const { borrowBook } = await import("@/lib/actions/loans");
    const res = await borrowBook(book.id, member.id);

    expect(res).toMatchObject({ ok: true, message: "actions.checkedOut" });
    expect(await db.query.loans.findFirst({ where: eq(loans.userId, member.id) })).toMatchObject({
      bookId: book.id,
      issuedById: staff.id,
    });
    expect(await db.select().from(borrowRequests)).toHaveLength(0);
  });

  it("staff can check out a specific free copy to a member with no request", async () => {
    const member = await makeUser(db, "member");
    const staff = await makeUser(db, "librarian");
    const book = await makeBook(db, 2, "Staff Lend Copy Book");
    const copy = await db.query.copies.findFirst({ where: eq(copies.bookId, book.id) });
    await signInAs(staff.id);

    const { borrowBook } = await import("@/lib/actions/loans");
    const res = await borrowBook(book.id, member.id, copy!.barcode);

    expect(res.ok).toBe(true);
    expect((await db.query.loans.findFirst({ where: eq(loans.userId, member.id) }))?.copyId).toBe(copy!.id);
  });

  it("a member cannot check out a book to another member without a request", async () => {
    const member = await makeUser(db, "member");
    const other = await makeUser(db, "member");
    const book = await makeBook(db, 1, "Member Lend Book");
    await signInAs(member.id);

    const { borrowBook } = await import("@/lib/actions/loans");
    const res = await borrowBook(book.id, other.id);

    expect(res.ok).toBe(false);
    expect(await db.select().from(loans)).toHaveLength(0);
  });
});
