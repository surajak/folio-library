import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { users } from "@/lib/db/schema";
import { claimInvitations, createInvitation, grantFirstAdmin, listInvitations, normalizeEmail, revokeInvitation } from "@/lib/invitations";

// Each test boots and migrates its own in-memory Postgres; allow for load in the full suite.
const TIMEOUT = 60_000;

describe("invitations", () => {
  it("normalizes email and sets a seven-day expiry", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const invite = await createInvitation(db, { libraryId: lib.id, email: "  Reader@Example.COM ", role: "librarian", createdBy: admin.id });
    expect(normalizeEmail("  Reader@Example.COM ")).toBe("reader@example.com");
    expect(invite.email).toBe("reader@example.com");
    expect(invite.expiresAt.getTime() - invite.createdAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  }, TIMEOUT);
  it("refuses invite for an existing member", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const reader = await makeUser(db, lib.id, "member");
    await expect(createInvitation(db, { libraryId: lib.id, email: reader.email, role: "admin", createdBy: admin.id })).rejects.toThrow();
  }, TIMEOUT);
  it("stores the invited role on the user when claimed", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    await createInvitation(db, { libraryId: lib.id, email: "r@example.com", role: "librarian", createdBy: admin.id });
    const [reader] = await db.insert(users).values({ email: "r@example.com" }).returning();

    const claimed = await claimInvitations(db, reader.email);

    expect(claimed).toEqual([{ libraryId: lib.id, role: "librarian" }]);
    expect((await db.select({ role: users.role }).from(users).where(eq(users.id, reader.id)))[0]?.role).toBe("librarian");
  }, TIMEOUT);
  it("does not claim an expired invite", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const invite = await createInvitation(db, { libraryId: lib.id, email: "late@example.com", role: "member", createdBy: admin.id });
    await db.execute(`update invitations set expires_at = now() - interval '1 day' where id = '${invite.id}'`);
    const [reader] = await db.insert(users).values({ email: "late@example.com" }).returning();
    expect(await claimInvitations(db, reader.email)).toEqual([]);
    expect((await listInvitations(db, lib.id)).find((i) => i.id === invite.id)?.status).toBe("expired");
  }, TIMEOUT);
  it("revoke then reissue succeeds", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const first = await createInvitation(db, { libraryId: lib.id, email: "again@example.com", role: "member", createdBy: admin.id });
    await revokeInvitation(db, first.id, lib.id);
    const second = await createInvitation(db, { libraryId: lib.id, email: "again@example.com", role: "member", createdBy: admin.id });
    expect(second.id).not.toBe(first.id);
  }, TIMEOUT);
  it("only one concurrent bootstrap grant succeeds", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const one = await makeUser(db, lib.id, "member");
    const two = await makeUser(db, lib.id, "member");
    const results = await Promise.all([
      grantFirstAdmin(db, lib.id, one.id, one.email),
      grantFirstAdmin(db, lib.id, two.id, two.email),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await db.select().from(users).where(eq(users.role, "admin"))).length).toBe(1);
  }, TIMEOUT);
});
