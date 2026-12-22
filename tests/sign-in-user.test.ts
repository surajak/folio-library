import { afterEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./helpers/db";
import { invitations, users } from "@/lib/db/schema";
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
  }, TIMEOUT);
  it("does not resolve a user whose invitation has expired", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const [invitee] = await db.insert(users).values({ email: "expired-invite@example.com" }).returning();
    const invite = await createInvitation(db, {
      email: invitee.email,
      role: "member",
      createdBy: admin.id,
    });
    await db.update(invitations).set({ expiresAt: new Date(Date.now() - 1) }).where(eq(invitations.id, invite.id));

    expect(await resolveSignInUser(db, { email: invitee.email })).toBeNull();
    expect(await db.select().from(users).where(eq(users.email, invitee.email))).toHaveLength(1);
    expect((await db.select({ role: users.role }).from(users).where(eq(users.id, invitee.id)))[0]?.role).toBeNull();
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
  it("fills the verified Google name and image on an invited row created before sign-in", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const [invitee] = await db.insert(users).values({ email: "invited@example.com" }).returning();
    await createInvitation(db, { email: invitee.email, role: "member", createdBy: admin.id });

    const userId = await resolveSignInUser(db, {
      email: "Invited@Example.com",
      name: "Invited Reader",
      image: "https://example.com/invited.png",
    });

    expect(userId).toBe(invitee.id);
    const [row] = await db.select().from(users).where(eq(users.id, invitee.id));
    expect(row).toMatchObject({
      name: "Invited Reader",
      image: "https://example.com/invited.png",
      role: null,
    });
  }, TIMEOUT);
  it("never overwrites an existing name or image", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db, "member", "Kept Name");
    await db.update(users).set({ image: "https://example.com/kept.png" }).where(eq(users.id, user.id));

    const userId = await resolveSignInUser(db, {
      email: user.email,
      name: "Different Name",
      image: "https://example.com/different.png",
    });

    expect(userId).toBe(user.id);
    const [row] = await db.select().from(users).where(eq(users.id, user.id));
    expect(row).toMatchObject({ name: "Kept Name", image: "https://example.com/kept.png" });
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
