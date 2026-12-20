import { describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { activity, invitations, libraries, users } from "@/lib/db/schema";
import { getLibrarySettings } from "@/lib/settings";
import { claimInvitations, createInvitation, grantFirstAdmin, listInvitations, normalizeEmail, revokeInvitation } from "@/lib/invitations";

// Each test boots and migrates its own in-memory Postgres; allow for load in the full suite.
const TIMEOUT = 60_000;
type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

function interleaveRoleAssignment(query: object, tx: Tx, state: { isUserSelect: boolean; injected: boolean }): object {
  return new Proxy(query, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property === "then" && typeof value === "function") {
        return (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(Reflect.apply(value, target, [])).then(async (rows: unknown) => {
            const user = (rows as { id: string }[])[0];
            if (state.isUserSelect && !state.injected && user) {
              state.injected = true;
              await tx.execute(sql`update users set role = 'admin' where id = ${user.id}`);
            }
            return rows;
          }).then(resolve, reject);
      }
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          if (property === "from" && args[0] === users) state.isUserSelect = true;
          const result: unknown = Reflect.apply(value, target, args);
          return typeof result === "object" && result !== null
            ? interleaveRoleAssignment(result, tx, state)
            : result;
        };
      }
      return value;
    },
  });
}

describe("invitations", () => {
  it("selects the lower id when settings rows share the earliest timestamp", async () => {
    const db = await createTestDb();
    const createdAt = new Date("2026-12-20T00:00:00.000Z");
    const higherId = "00000000-0000-0000-0000-000000000002";
    const lowerId = "00000000-0000-0000-0000-000000000001";
    await db.insert(libraries).values({ id: higherId, name: "Inserted first", slug: "inserted-first", code: "HIGH", createdAt });
    await db.insert(libraries).values({ id: lowerId, name: "Canonical", slug: "canonical", code: "LOW", createdAt });

    expect((await getLibrarySettings(db))?.id).toBe(lowerId);
  }, TIMEOUT);

  it("normalizes email and sets a seven-day expiry", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const invite = await createInvitation(db, { email: "  Reader@Example.COM ", role: "librarian", createdBy: admin.id });
    expect(normalizeEmail("  Reader@Example.COM ")).toBe("reader@example.com");
    expect(invite.email).toBe("reader@example.com");
    expect(invite.expiresAt.getTime() - invite.createdAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    const [audit] = await db.select().from(activity).where(eq(activity.action, "user.invite"));
    expect(audit.i18n?.params?.library).toBe(library.name);
  }, TIMEOUT);
  it("creates an invitation and audit row without library settings", async () => {
    const db = await createTestDb();
    const admin = await makeUser(db, "admin");

    const invite = await createInvitation(db, { email: "reader@example.com", role: "member", createdBy: admin.id });

    expect((await db.select().from(invitations).where(eq(invitations.id, invite.id)))[0]).toBeDefined();
    const [audit] = await db.select().from(activity).where(eq(activity.action, "user.invite"));
    expect(audit.i18n?.params?.library).toBeNull();
  }, TIMEOUT);
  it("refuses invite for an existing member", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const reader = await makeUser(db, "member");
    await expect(createInvitation(db, { email: reader.email, role: "admin", createdBy: admin.id })).rejects.toThrow();
  }, TIMEOUT);
  it("stores the invited role on the user when claimed", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    await createInvitation(db, { email: "r@example.com", role: "librarian", createdBy: admin.id });
    const [reader] = await db.insert(users).values({ email: "r@example.com" }).returning();

    const claimed = await claimInvitations(db, reader.email);

    expect(claimed).toBe("librarian");
    expect((await db.select({ role: users.role }).from(users).where(eq(users.id, reader.id)))[0]?.role).toBe("librarian");
  }, TIMEOUT);
  it("does not claim an expired invite", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const invite = await createInvitation(db, { email: "late@example.com", role: "member", createdBy: admin.id });
    await db.execute(`update invitations set expires_at = now() - interval '1 day' where id = '${invite.id}'`);
    const [reader] = await db.insert(users).values({ email: "late@example.com" }).returning();
    expect(await claimInvitations(db, reader.email)).toBeNull();
    expect((await listInvitations(db)).find((i) => i.id === invite.id)?.status).toBe("expired");
  }, TIMEOUT);
  it("revoke then reissue succeeds", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const first = await createInvitation(db, { email: "again@example.com", role: "member", createdBy: admin.id });
    await revokeInvitation(db, first.id);
    const second = await createInvitation(db, { email: "again@example.com", role: "member", createdBy: admin.id });
    expect(second.id).not.toBe(first.id);
  }, TIMEOUT);
  it("rejects a second active invitation for the same email", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    await createInvitation(db, { email: "duplicate@example.com", role: "member", createdBy: admin.id });
    await expect(createInvitation(db, { email: " DUPLICATE@example.com ", role: "librarian", createdBy: admin.id })).rejects.toThrow();
  }, TIMEOUT);
  it("does not downgrade an existing role when claimed", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const [reader] = await db.insert(users).values({ email: "existing@example.com", role: "admin" }).returning();
    await db.insert(invitations).values({
      email: reader.email,
      role: "member",
      createdBy: admin.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });

    expect(await claimInvitations(db, reader.email)).toBe("admin");
    expect((await db.select({ role: users.role }).from(users).where(eq(users.id, reader.id)))[0]?.role).toBe("admin");
  }, TIMEOUT);
  it("keeps a role assigned after the initial read while claiming", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    const [reader] = await db.insert(users).values({ email: "raced@example.com" }).returning();
    await db.insert(invitations).values({
      email: reader.email,
      role: "member",
      createdBy: admin.id,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    const state = { isUserSelect: false, injected: false };
    const raceDb = {
      transaction: (callback: (tx: Tx) => Promise<unknown>) =>
        db.transaction((tx) => callback(new Proxy(tx, {
          get(target, property) {
            const value: unknown = Reflect.get(target, property, target);
            if (property === "select" && typeof value === "function") {
              return (...args: unknown[]) =>
                interleaveRoleAssignment(Reflect.apply(value, target, args) as object, target, state);
            }
            return typeof value === "function" ? value.bind(target) : value;
          },
        }))),
    } as unknown as DB;

    expect(await claimInvitations(raceDb, reader.email)).toBe("admin");
    expect((await db.select({ role: users.role }).from(users).where(eq(users.id, reader.id)))[0]?.role).toBe("admin");
    expect(state.injected).toBe(true);
  }, TIMEOUT);
  it("only one concurrent bootstrap grant succeeds", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const one = await makeUser(db, null);
    const two = await makeUser(db, null);
    const results = await Promise.all([
      grantFirstAdmin(db, one.id, one.email),
      grantFirstAdmin(db, two.id, two.email),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await db.select().from(users).where(eq(users.role, "admin"))).length).toBe(1);
  }, TIMEOUT);
});
