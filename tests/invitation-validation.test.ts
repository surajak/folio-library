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
vi.mock("@/i18n/server", () => ({
  getI18n: async () => ({ tk: (key: string) => key, t: (key: string) => key }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { getDb } from "@/lib/db/client";
import { revalidatePath } from "next/cache";
import { activity, invitations, users } from "@/lib/db/schema";
import { createInvitationAction, revokeInvitationAction } from "@/lib/actions/invitations";
import { authorize, type CurrentUser } from "@/lib/session";
import { AppError } from "@/lib/errors";
import { createInvitation } from "@/lib/invitations";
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
  it("reuses an existing user row when creating an invitation", async () => {
    const db = await getDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const [existingUser] = await db.insert(users).values({ email: "existing-invitee@example.com" }).returning();
    vi.mocked(authorize).mockResolvedValue({
      id: admin.id,
      name: admin.name ?? admin.email,
      email: admin.email,
      image: null,
      role: "admin",
      library: lib,
      libraries: [],
    } satisfies CurrentUser);

    const result = await createInvitationAction({ email: " Existing-Invitee@Example.com ", role: "member" });

    expect(result.ok).toBe(true);
    const matchingUsers = await db.select().from(users).where(eq(users.email, existingUser.email));
    expect(matchingUsers).toHaveLength(1);
    const [invite] = await db.select().from(invitations).where(eq(invitations.email, existingUser.email));
    const [audit] = await db.select().from(activity).where(eq(activity.subjectUserId, existingUser.id));
    expect(invite).toBeDefined();
    expect(audit.action).toBe("user.invite");
  }, TIMEOUT);
  it("denies invitation creation for a caller without users:manage", async () => {
    const db = await getDb();
    const lib = await makeLibrary(db);
    const member = await makeUser(db, lib.id, "member");
    const caller: CurrentUser = {
      id: member.id,
      name: member.name ?? member.email,
      email: member.email,
      image: null,
      role: "member",
      library: lib,
      libraries: [],
    };
    vi.mocked(authorize).mockImplementation(async (permission) => {
      if (permission === "users:manage" && caller.role !== "admin") throw new AppError("errors.noPermission");
      return caller;
    });

    const result = await createInvitationAction({ email: "denied-create@example.com", role: "member" });

    expect(result.ok).toBe(false);
    expect(authorize).toHaveBeenCalledWith("users:manage");
    expect(await db.select().from(users).where(eq(users.email, "denied-create@example.com"))).toHaveLength(0);
    expect(await db.select().from(invitations).where(eq(invitations.email, "denied-create@example.com"))).toHaveLength(0);
  }, TIMEOUT);
  it("denies invitation revocation for a caller without users:manage", async () => {
    const db = await getDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const invite = await createInvitation(db, {
      libraryId: lib.id,
      email: "denied-revoke@example.com",
      role: "member",
      createdBy: admin.id,
    });
    const member = await makeUser(db, lib.id, "member");
    const caller: CurrentUser = {
      id: member.id,
      name: member.name ?? member.email,
      email: member.email,
      image: null,
      role: "member",
      library: lib,
      libraries: [],
    };
    vi.mocked(authorize).mockImplementation(async (permission) => {
      if (permission === "users:manage" && caller.role !== "admin") throw new AppError("errors.noPermission");
      return caller;
    });

    const result = await revokeInvitationAction(invite.id);

    expect(result.ok).toBe(false);
    expect(authorize).toHaveBeenCalledWith("users:manage");
    const [unchanged] = await db.select().from(invitations).where(eq(invitations.id, invite.id));
    expect(unchanged.status).toBe("active");
    expect(await db.select().from(activity).where(eq(activity.action, "user.inviteRevoke"))).toHaveLength(0);
  }, TIMEOUT);
});
