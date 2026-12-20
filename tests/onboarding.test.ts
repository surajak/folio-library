import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { invitations, users } from "@/lib/db/schema";
import { completeSignIn, createInvitation, normalizeEmail } from "@/lib/invitations";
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
  }, TIMEOUT);
  it("does not create a user for an ineligible verified email", async () => {
    const db = await createTestDb();
    await makeLibrary(db);

    const userId = await resolveSignInUser(db, { email: "drive-by@example.com", name: "Drive By" });

    expect(userId).toBeNull();
    expect(await db.select().from(users)).toHaveLength(0);
  }, TIMEOUT);
  it("does not treat an app user as invalid when they are not a demo user", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const user = await makeUser(db, lib.id, "member", "Real Reader");
    expect(user.isDemo).toBe(false);
    expect((await db.select().from(users).where(eq(users.id, user.id)))[0]?.role).toBe("member");
  }, TIMEOUT);
  it("onboards a first-time Google bootstrap admin through the resolved database user", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    vi.stubEnv("INITIAL_ADMIN_EMAIL", "Admin@Example.com");
    // Case and surrounding whitespace must match the configured admin email.
    const userId = await resolveSignInUser(db, { email: "  Admin@Example.com ", name: "First Admin", image: null });
    expect(userId).toBeTruthy();
    if (!userId) throw new Error("Bootstrap admin was not resolved");
    await completeSignIn(db, { email: normalizeEmail("Admin@Example.com"), userId, emailVerified: true });
    const [admin] = await db.select({ role: users.role }).from(users).where(eq(users.id, userId));
    expect(admin).toEqual({ role: "admin" });
  }, TIMEOUT);
  it("claims an active invitation for its existing user row", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const [invitee] = await db.insert(users).values({ email: "invitee@example.com" }).returning();
    const invite = await createInvitation(db, {
      libraryId: lib.id,
      email: invitee.email,
      role: "librarian",
      createdBy: admin.id,
    });

    const userId = await resolveSignInUser(db, { email: " Invitee@Example.com ", name: "Invitee" });
    expect(userId).toBe(invitee.id);
    await completeSignIn(db, { email: invitee.email, userId: userId!, emailVerified: true });
    expect(await resolveSignInUser(db, { email: invitee.email })).toBe(invitee.id);

    const [claimedUser] = await db.select({ role: users.role }).from(users).where(eq(users.id, invitee.id));
    const [claimedInvite] = await db.select().from(invitations).where(eq(invitations.id, invite.id));
    expect(claimedUser).toEqual({ role: "librarian" });
    expect(claimedInvite).toMatchObject({ status: "claimed", claimedBy: invitee.id });
  }, TIMEOUT);
});
