import { beforeEach, describe, expect, it } from "vitest";
import { and, eq, gt, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { borrowRequests } from "@/lib/db/schema";
import { createTestDb, makeLibrary, resetDb } from "./helpers/db";

/**
 * Emulates postgres.js serialize() -> Buffer.byteLength(param), which throws
 * TypeError when an untyped Date reaches the driver as a raw query parameter.
 */
function rejectRawDates(params: unknown) {
  if (Array.isArray(params)) {
    for (const param of params) {
      if (param instanceof Date) {
        throw new TypeError(
          'The "string" argument must be of type string or an instance of Buffer or ArrayBuffer. Received an instance of Date',
        );
      }
    }
  }
}

describe("timestamp parameter serialization", () => {
  let db: DB;

  beforeEach(async () => {
    db = await createTestDb();
    await resetDb(db);
    await makeLibrary(db);
  });

  it("rejects raw Date interpolation in sql templates (reproduces production error)", async () => {
    const now = new Date();
    const query = db
      .select({ id: borrowRequests.id })
      .from(borrowRequests)
      .where(and(eq(borrowRequests.status, "pending"), sql`${borrowRequests.expiresAt} > ${now}`))
      .toSQL();

    expect(() => rejectRawDates(query.params)).toThrow(TypeError);
  });

  it("typed gt() comparison serializes the Date to an ISO string", async () => {
    const now = new Date();
    const query = db
      .select({ id: borrowRequests.id })
      .from(borrowRequests)
      .where(and(eq(borrowRequests.status, "pending"), gt(borrowRequests.expiresAt, now)))
      .toSQL();

    expect(query.params.some((p) => p instanceof Date)).toBe(false);
    expect(query.params).toContain(now.toISOString());
  });
});
