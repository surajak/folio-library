import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "./helpers/db";
import { users } from "@/lib/db/schema";
import { resolveSignInUser } from "@/lib/sign-in-user";

// Each test boots and migrates its own in-memory Postgres; allow for load in the full suite.
const TIMEOUT = 60_000;

describe("resolveSignInUser", () => {
  it("creates one non-demo user row for a first-time email and returns its id", async () => {
    const db = await createTestDb();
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
  it("returns the same id for a second call and creates no second row", async () => {
    const db = await createTestDb();
    const first = await resolveSignInUser(db, { email: "same@example.com", name: "Original Name" });
    // Case and surrounding whitespace differences must resolve to the same row.
    const second = await resolveSignInUser(db, { email: " Same@Example.com " });
    expect(second).toBe(first);
    const rows = await db.select().from(users).where(eq(users.id, first));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.name).toBe("Original Name");
  }, TIMEOUT);
});