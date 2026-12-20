import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { memberships, users, type Role } from "@/lib/db/schema";
import { createTestDb, makeLibrary } from "./helpers/db";
import type { DB } from "@/lib/db/client";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getDb: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db/client", () => ({ getDb: mocks.getDb }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));

let db: DB;

beforeEach(async () => {
  vi.resetModules();
  db = await createTestDb();
  mocks.getDb.mockReset();
  mocks.getDb.mockResolvedValue(db);
  mocks.auth.mockReset();
});

describe("role gate", () => {
  it("a null role grants no access", async () => {
    const lib = await makeLibrary(db);
    const [user] = await db.insert(users).values({ email: "null-role@test.local", role: null }).returning();
    await db.insert(memberships).values({ libraryId: lib.id, userId: user.id, role: "member" });
    mocks.auth.mockResolvedValue({ user: { id: user.id } });

    const first = await import("@/lib/session");
    expect(await first.getCurrentUser()).toBeNull();

    await db.update(users).set({ role: "member" }).where(eq(users.id, user.id));
    vi.resetModules();
    const fresh = await import("@/lib/session");
    expect((await fresh.getCurrentUser())?.role).toBe("member");
  });

  it("roles come from the user row, not from memberships", async () => {
    const lib = await makeLibrary(db);
    const [user] = await db.insert(users).values({ email: "role-source@test.local", role: "librarian" }).returning();
    await db.insert(memberships).values({ libraryId: lib.id, userId: user.id, role: "admin" });
    mocks.auth.mockResolvedValue({ user: { id: user.id } });

    const { getCurrentUser } = await import("@/lib/session");
    const current = await getCurrentUser();

    expect(current?.role).toBe("librarian" satisfies Role);
  });
});
