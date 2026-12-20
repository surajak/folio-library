// Deliberately not marked "server-only": src/lib/bootstrap.ts consumes grantFirstAdmin from
// CLI scripts (scripts/db-setup.ts, scripts/admin-grant.ts), where the marker throws under tsx.
import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, invitations, libraries, memberships, users, type Invitation, type Role } from "@/lib/db/schema";
import { activityText, keyParam } from "@/i18n/stored";
import type { MessageKey } from "@/i18n/translate";
import { AppError } from "@/lib/errors";
import { defaultLibrary } from "@/lib/tenancy";

const DAY = 24 * 60 * 60 * 1000;
const EXPIRY_MS = 7 * DAY;

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

/**
 * The invitation activity/error keys are registered by the invitations UI task. Cast at this
 * boundary so this module typechecks before those dictionaries land; no behaviour depends on it.
 */
function audit(key: string, params?: Parameters<typeof activityText>[1]) {
  return activityText(key as MessageKey, params);
}

function inviteError(key: string): AppError {
  return new AppError(key as MessageKey);
}

function auditParams(member: string | null, email: string, role: Role, library: string | null) {
  return { member, email, role: keyParam(`roles.${role}`), library };
}

/** PGlite and postgres.js return raw rows in different shapes; Drizzle's own locking code does this too. */
async function lockLibrary(tx: Tx, libraryId: string) {
  const res = await tx.execute(sql`select id, name from libraries where id = ${libraryId} for update`);
  const rows = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as { id: string; name: string }[];
  return rows[0] ?? null;
}

export type InvitationView = {
  id: string;
  email: string;
  role: Role;
  status: "active" | "claimed" | "expired" | "revoked";
  expiresAt: Date;
  createdAt: Date;
};

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export async function createInvitation(
  db: DB,
  input: { libraryId: string; email: string; role: Role; createdBy: string; subjectUserId?: string },
): Promise<Invitation> {
  const email = normalizeEmail(input.email);
  return db.transaction(async (tx) => {
    const [alreadyMember] = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.libraryId, input.libraryId), eq(users.email, email)))
      .limit(1);
    if (alreadyMember) throw inviteError("errors.inviteExists");

    const [active] = await tx
      .select({ id: invitations.id })
      .from(invitations)
      .where(and(eq(invitations.libraryId, input.libraryId), eq(invitations.email, email), eq(invitations.status, "active")))
      .limit(1);
    if (active) throw inviteError("errors.inviteExists");

    const now = new Date();
    const [invite] = await tx
      .insert(invitations)
      .values({
        libraryId: input.libraryId,
        email,
        role: input.role,
        createdBy: input.createdBy,
        createdAt: now,
        expiresAt: new Date(now.getTime() + EXPIRY_MS),
      })
      .returning();

    const [creator] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, input.createdBy)).limit(1);
    const [lib] = await tx.select({ name: libraries.name }).from(libraries).where(eq(libraries.id, input.libraryId)).limit(1);
    // The caller creates the invitee's user row first, so audit can name a subject; the email is in the message either way.
    await tx.insert(activity).values({
      libraryId: input.libraryId,
      actorId: input.createdBy,
      subjectUserId: input.subjectUserId,
      action: "user.invite",
      ...audit("activity.userInvite", auditParams(creator?.name ?? creator?.email ?? email, email, invite.role, lib?.name ?? null)),
    });
    return invite;
  });
}

export async function revokeInvitation(db: DB, invitationId: string, libraryId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const revoked = await tx
      .update(invitations)
      .set({ status: "revoked", updatedAt: new Date() })
      .where(and(eq(invitations.id, invitationId), eq(invitations.libraryId, libraryId), eq(invitations.status, "active")))
      .returning();
    if (!revoked.length) throw inviteError("errors.inviteNotFound");

    const invite = revoked[0];
    const [creator] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, invite.createdBy)).limit(1);
    const [lib] = await tx.select({ name: libraries.name }).from(libraries).where(eq(libraries.id, libraryId)).limit(1);
    await tx.insert(activity).values({
      libraryId,
      actorId: invite.createdBy,
      action: "user.inviteRevoke",
      ...audit("activity.userInviteRevoke", auditParams(creator?.name ?? creator?.email ?? invite.email, invite.email, invite.role, lib?.name ?? null)),
    });
  });
}

export async function listInvitations(db: DB, libraryId: string): Promise<InvitationView[]> {
  const rows = await db
    .select({
      id: invitations.id,
      email: invitations.email,
      role: invitations.role,
      status: invitations.status,
      expiresAt: invitations.expiresAt,
      createdAt: invitations.createdAt,
    })
    .from(invitations)
    .where(eq(invitations.libraryId, libraryId))
    .orderBy(asc(invitations.createdAt));
  const now = Date.now();
  return rows.map((row) => ({
    ...row,
    // `expired` is a displayed state only; the stored status stays active so reissue works.
    status: row.status === "active" && row.expiresAt.getTime() < now ? "expired" : row.status,
  }));
}

export async function claimInvitations(db: DB, email: string): Promise<Array<{ libraryId: string; role: Role }>> {
  const normalized = normalizeEmail(email);
  return db.transaction(async (tx) => {
    const [user] = await tx.select({ id: users.id, name: users.name }).from(users).where(eq(users.email, normalized)).limit(1);
    if (!user) return [];

    const rows = await tx
      .select()
      .from(invitations)
      .where(and(eq(invitations.email, normalized), eq(invitations.status, "active")))
      .orderBy(asc(invitations.libraryId));

    const claimed: Array<{ libraryId: string; role: Role }> = [];
    for (const invite of rows) {
      // Lock libraries in id order, so concurrent multi-library claims cannot deadlock.
      const lib = await lockLibrary(tx, invite.libraryId);
      if (!lib) continue;

      const now = new Date();
      const [live] = await tx
        .select({ id: invitations.id })
        .from(invitations)
        .where(and(eq(invitations.id, invite.id), eq(invitations.status, "active"), gt(invitations.expiresAt, now)))
        .limit(1);
      if (!live) continue;

      const [consumed] = await tx
        .update(invitations)
        .set({ status: "claimed", claimedBy: user.id, claimedAt: now, updatedAt: now })
        .where(and(eq(invitations.id, invite.id), eq(invitations.status, "active")))
        .returning({ role: invitations.role });
      if (!consumed) continue;

      const [existing] = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.libraryId, invite.libraryId), eq(memberships.userId, user.id)))
        .limit(1);
      if (!existing) {
        await tx.insert(memberships).values({ libraryId: invite.libraryId, userId: user.id, role: consumed.role });
      }
      await tx.insert(activity).values({
        libraryId: invite.libraryId,
        actorId: user.id,
        subjectUserId: user.id,
        action: "user.inviteClaim",
        ...audit("activity.userInviteClaim", auditParams(user.name ?? normalized, normalized, consumed.role, lib.name)),
      });
      claimed.push({ libraryId: invite.libraryId, role: consumed.role });
    }
    return claimed;
  });
}

export async function grantFirstAdmin(db: DB, libraryId: string, userId: string, email: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    // Same pattern as circulation in src/lib/library.ts: lock before checking, then insert.
    const lib = await lockLibrary(tx, libraryId);
    if (!lib) return false;

    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(memberships)
      .where(and(eq(memberships.libraryId, libraryId), eq(memberships.role, "admin")));
    if (count > 0) return false;

    const normalized = normalizeEmail(email);
    // A recovery/bootstrap address may already be a plain member: promote, never duplicate.
    const [existing] = await tx
      .select({ id: memberships.id, role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.libraryId, libraryId), eq(memberships.userId, userId)))
      .limit(1);
    if (existing) {
      if (existing.role !== "admin") await tx.update(memberships).set({ role: "admin" }).where(eq(memberships.id, existing.id));
    } else {
      await tx.insert(memberships).values({ libraryId, userId, role: "admin" });
    }
    // Bootstrap wins over invitations: burn this email's active invites, grant no invite roles.
    await tx
      .update(invitations)
      .set({ status: "revoked", updatedAt: new Date() })
      .where(and(eq(invitations.email, normalized), eq(invitations.status, "active")));
    await tx.insert(activity).values({
      libraryId,
      actorId: userId,
      subjectUserId: userId,
      action: "user.join",
      ...audit("activity.userJoin", auditParams(normalized, normalized, "admin", lib.name)),
    });
    return true;
  });
}

export async function completeSignIn(
  db: DB,
  input: { email: string; userId: string; emailVerified: boolean },
): Promise<void> {
  if (!input.emailVerified) throw new Error("Email must be verified before onboarding");
  const email = normalizeEmail(input.email);
  // R1: read the single value directly; onboarding must not require the other production env vars.
  const adminEmail = (process.env.INITIAL_ADMIN_EMAIL ?? "").trim().toLowerCase();

  if (adminEmail && email === adminEmail) {
    const lib = await defaultLibrary(db);
    if (lib) {
      const [{ count }] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(memberships)
        .where(and(eq(memberships.libraryId, lib.id), eq(memberships.role, "admin")));
      if (count === 0 && (await grantFirstAdmin(db, lib.id, input.userId, email))) return;
    }
  }
  await claimInvitations(db, email);
}
