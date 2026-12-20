import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./helpers/db";
import { invitations, memberships, users } from "@/lib/db/schema";
import { createInvitation } from "@/lib/invitations";
import { resolveSignInUser } from "@/lib/sign-in-user";
import { makeLibrary, makeUser } from "./helpers/db";

// Each test boots and migrates its own in-memory Postgres; allow for load in the full suite.
const TIMEOUT = 60_000;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolveSignInUser", () => {
  it("does not create a user for an ineligible verified email", async () => {
    const db = await createTestDb();
    const id = await resolveSignInUser(db, { email: "drive-by@example.com", name: "Drive By" });

    expect(id).toBeNull();
    expect(await db.select().from(users)).toHaveLength(0);
    expect(await db.select().from(memberships)).toHaveLength(0);
  }, TIMEOUT);
  it("does not resolve a user whose invitation has expired", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const [invitee] = await db.insert(users).values({ email: "expired-invite@example.com" }).returning();
    const invite = await createInvitation(db, {
      libraryId: lib.id,
      email: invitee.email,
      role: "member",
      createdBy: admin.id,
    });
    await db.update(invitations).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(invitations.id, invite.id));

    expect(await resolveSignInUser(db, { email: invitee.email })).toBeNull();
    expect(await db.select().from(users).where(eq(users.email, invitee.email))).toHaveLength(1);
    expect(await db.select().from(memberships).where(eq(memberships.userId, invitee.id))).toHaveLength(0);
  }, TIMEOUT);
  it("creates one non-demo user row for a bootstrap-eligible email", async () => {
    const db = await createTestDb();
    vi.stubEnv("INITIAL_ADMIN_EMAIL", " New.Reader+google@Example.com ");
    const id = await resolveSignInUser(db, {
      email: "New.Reader+google@example.com",
      name: "New Reader",
      image: "https://example.com/avatar.png",
    });
    const rows = await db.select().from(users);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id,
      email: "new.reader+google@example.com",
      name: "New Reader",
      image: "https://example.com/avatar.png",
      isDemo: false,
    });
  }, TIMEOUT);
  it("returns the same id for a second bootstrap-eligible call without adding a row", async () => {
    const db = await createTestDb();
    vi.stubEnv("INITIAL_ADMIN_EMAIL", "same@example.com");
    const first = await resolveSignInUser(db, { email: "same@example.com", name: "Original Name" });
    // Case and surrounding whitespace differences must resolve to the same row.
    const second = await resolveSignInUser(db, { email: " Same@Example.com " });
    expect(second).toBe(first);
    const rows = await db.select().from(users).where(eq(users.id, first!));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("Original Name");
  }, TIMEOUT);
});
