import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { memberships } from "@/lib/db/schema";
import { completeSignIn, normalizeEmail } from "@/lib/invitations";
import { resolveSignInUser } from "@/lib/sign-in-user";

// Each test boots and migrates its own in-memory Postgres; allow for load in the full suite.
const TIMEOUT = 60_000;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("sign-in onboarding", () => {
  it("rejects unverified email before onboarding", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    await expect(completeSignIn(db, { email: "r@example.com", userId: "00000000-0000-0000-0000-000000000099", emailVerified: false })).rejects.toThrow();
    expect((await db.select().from(memberships))).toHaveLength(0);
  }, TIMEOUT);
  it("does not treat a non-demo user as invalid when they have a membership", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const user = await makeUser(db, lib.id, "member", "Real Reader");
    expect(user.isDemo).toBe(false);
    expect((await db.select().from(memberships).where(eq(memberships.userId, user.id)))).toHaveLength(1);
  }, TIMEOUT);
  it("onboards a first-time Google bootstrap admin through the resolved database user", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    vi.stubEnv("INITIAL_ADMIN_EMAIL", "Admin@Example.com");
    // Case and surrounding whitespace must match the configured admin email.
    const userId = await resolveSignInUser(db, { email: "  Admin@Example.com ", name: "First Admin", image: null });
    await completeSignIn(db, { email: normalizeEmail("Admin@Example.com"), userId, emailVerified: true });
    // grantFirstAdmin inserts the membership with the resolved database id: no FK violation.
    const [membership] = await db
      .select({ role: memberships.role, libraryId: memberships.libraryId })
      .from(memberships)
      .where(eq(memberships.userId, userId));
    expect(membership).toEqual({ role: "admin", libraryId: lib.id });
  }, TIMEOUT);
});