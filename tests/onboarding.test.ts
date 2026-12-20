import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { memberships } from "@/lib/db/schema";
import { completeSignIn } from "@/lib/invitations";

describe("sign-in onboarding", () => {
  it("rejects unverified email before onboarding", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    await expect(completeSignIn(db, { email: "r@example.com", userId: "00000000-0000-0000-0000-000000000099", emailVerified: false })).rejects.toThrow();
    expect((await db.select().from(memberships))).toHaveLength(0);
  });
  it("does not treat a non-demo user as invalid when they have a membership", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const user = await makeUser(db, lib.id, "member", "Real Reader");
    expect(user.isDemo).toBe(false);
    expect((await db.select().from(memberships).where(eq(memberships.userId, user.id)))).toHaveLength(1);
  });
});
