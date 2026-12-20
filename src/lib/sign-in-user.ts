// Deliberately not marked "server-only": the test suite imports this directly.
import { and, eq, gt } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { invitations, memberships, users } from "@/lib/db/schema";
import { normalizeEmail } from "@/lib/invitations";

/**
 * Resolves the `users` row for an eligible verified sign-in, creating it only for
 * the bootstrap address or an active invitation. Auth.js issues a fresh random id
 * for every OAuth sign-in (no adapter is configured), so access must key off this row.
 *
 * Idempotent: repeated calls for the same email resolve the same row, so it is safe
 * to call from both the signIn and the jwt callbacks of one sign-in.
 */
export async function resolveSignInUser(
  db: DB,
  input: { email: string; name?: string | null; image?: string | null },
): Promise<string | null> {
  const email = normalizeEmail(input.email);
  const initialAdminEmail = normalizeEmail(process.env.INITIAL_ADMIN_EMAIL ?? "");
  const isBootstrapEligible = initialAdminEmail !== "" && email === initialAdminEmail;
  const now = new Date();
  const [activeInvitation] = isBootstrapEligible
    ? []
    : await db
        .select({ id: invitations.id })
        .from(invitations)
        .where(and(eq(invitations.email, email), eq(invitations.status, "active"), gt(invitations.expiresAt, now)))
        .limit(1);
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) {
    if (isBootstrapEligible || activeInvitation) return existing.id;
    const [membership] = await db.select({ id: memberships.id }).from(memberships).where(eq(memberships.userId, existing.id)).limit(1);
    return membership ? existing.id : null;
  }
  if (!isBootstrapEligible && !activeInvitation) return null;

  try {
    // `isDemo` is deliberately never set: a Google user is never a demo row (schema default false).
    const [created] = await db
      .insert(users)
      .values({ email, name: input.name ?? null, image: input.image ?? null })
      .returning({ id: users.id });
    return created.id;
  } catch (err) {
    // Concurrent first sign-ins for the same email: the unique index on `users.email`
    // lets exactly one insert win; the loser reads the winner's row instead of failing.
    const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (row) return row.id;
    throw err;
  }
}
