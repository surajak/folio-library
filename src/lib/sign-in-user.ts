// Deliberately not marked "server-only": the test suite imports this directly.
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { normalizeEmail } from "@/lib/invitations";

/**
 * Resolves the `users` row for a verified sign-in, creating it on first sight, and
 * returns its database id. Auth.js issues a fresh random id for every OAuth sign-in
 * (no adapter is configured), so nothing in the auth flow may use `user.id`:
 * memberships, `token.uid` and sessions all have to key off this row instead.
 *
 * Idempotent: repeated calls for the same email resolve the same row, so it is safe
 * to call from both the signIn and the jwt callbacks of one sign-in.
 */
export async function resolveSignInUser(
  db: DB,
  input: { email: string; name?: string | null; image?: string | null },
): Promise<string> {
  const email = normalizeEmail(input.email);
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) return existing.id;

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