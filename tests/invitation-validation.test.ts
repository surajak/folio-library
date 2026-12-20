import { describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { invitationInput } from "@/lib/validation";

// Each test boots and migrates its own in-memory Postgres; allow for load in the full suite.
const TIMEOUT = 60_000;

// Point the actions at a fresh in-memory Postgres instead of the app database, and hand out a
// fixed signed-in admin instead of a real session.
vi.mock("@/lib/db/client", async () => {
  const { createTestDb } = await import("./helpers/db");
  const db = createTestDb();
  return { getDb: () => db };
});
vi.mock("@/lib/session", () => ({ authorize: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { getDb } from "@/lib/db/client";
import { revalidatePath } from "next/cache";
import { activity, invitations, users } from "@/lib/db/schema";
import { createInvitationAction } from "@/lib/actions/invitations";
import { authorize, type CurrentUser } from "@/lib/session";
import { makeLibrary, makeUser } from "./helpers/db";

describe("invitation input", () => {
  it("normalizes email and accepts the three roles", () => {
    for (const role of ["member", "librarian", "admin"]) {
      expect(invitationInput.parse({ email: "  R@Example.com ", role })).toEqual({ email: "r@example.com", role });
    }
  });
  it("rejects an invalid email or role", () => {
    expect(() => invitationInput.parse({ email: "nope", role: "member" })).toThrow();
    expect(() => invitationInput.parse({ email: "r@example.com", role: "owner" })).toThrow();
  });
});

describe("createInvitationAction", () => {
  it("creates the invitee's user row and records the invite with them as the audit subject", async () => {
    const db = await getDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    vi.mocked(authorize).mockResolvedValue({
      id: admin.id,
      name: admin.name ?? admin.email,
      email: admin.email,
      image: null,
      role: "admin",
      library: lib,
      libraries: [],
    } satisfies CurrentUser);

    const result = await createInvitationAction({ email: "  New@Example.com ", role: "member" });

    expect(result.ok).toBe(true);
    // R5: the invitee had no account; one was created, normalized, and is not a demo account.
    const [invitee] = await db.select().from(users).where(eq(users.email, "new@example.com"));
    expect(invitee).toBeDefined();
    expect(invitee.isDemo).toBe(false);
    const [invite] = await db.select().from(invitations).where(eq(invitations.email, "new@example.com"));
    expect(invite.role).toBe("member");
    const [audit] = await db.select().from(activity).where(eq(activity.action, "user.invite"));
    expect(audit.subjectUserId).toBe(invitee.id);
    expect(revalidatePath).toHaveBeenCalledWith("/invitations");
  }, TIMEOUT);
});