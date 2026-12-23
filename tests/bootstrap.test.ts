import { describe, expect, it } from "vitest";
import { sql, type SQL } from "drizzle-orm";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import type { DB } from "@/lib/db/client";
import { ensureInitialLibrary, recoverFirstAdmin } from "@/lib/bootstrap";

// Each test boots and migrates its own in-memory Postgres; allow for load in the full suite.
const TIMEOUT = 60_000;

// PGlite and postgres.js return raw results in different shapes; normalize like tests/library.test.ts.
const rows = async (db: DB, query: SQL): Promise<unknown[]> => {
  const res = await db.execute(query);
  return (Array.isArray(res) ? res : (res as unknown as { rows: unknown[] }).rows) as unknown[];
};

describe("production bootstrap", () => {
  it("creates one empty library with deployed name and code", async () => {
    const db = await createTestDb();
    const lib = await ensureInitialLibrary(db, { libraryName: "Main Library", libraryCode: "MAIN" });
    expect(lib).toMatchObject({ name: "Main Library", code: "MAIN", slug: "main-library" });
    expect(await rows(db, sql`select name, code from libraries`)).toEqual([{ name: "Main Library", code: "MAIN" }]);
    expect(lib?.loanDays).toBe(14);
    expect(await rows(db, sql`select count(*)::int as n from libraries`)).toEqual([{ n: 1 }]);
    expect(await rows(db, sql`select count(*)::int as n from users`)).toEqual([{ n: 0 }]);
    expect(await rows(db, sql`select count(*)::int as n from books`)).toEqual([{ n: 0 }]);
    expect(await rows(db, sql`select count(*)::int as n from loans`)).toEqual([{ n: 0 }]);
  }, TIMEOUT);
  it("leaves an existing database completely unchanged", async () => {
    const db = await createTestDb();
    const existing = await makeLibrary(db);
    expect(await ensureInitialLibrary(db, { libraryName: "Other", libraryCode: "OTH" })).toBeNull();
    expect(await rows(db, sql`select code from libraries`)).toEqual([{ code: existing.code }]);
  }, TIMEOUT);
  it("recovery refuses a mismatched email or an existing admin", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    await expect(recoverFirstAdmin(db, "wrong@example.com", "admin@example.com")).rejects.toThrow();
    await makeUser(db, "admin");
    await expect(recoverFirstAdmin(db, "admin@example.com", "admin@example.com")).rejects.toThrow();
  }, TIMEOUT);
});
