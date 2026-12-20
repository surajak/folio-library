// Production bootstrap: creates the one initial library at deploy time and recovers a
// lost first-admin grant. Consumed by scripts/db-setup.ts and scripts/admin-grant.ts.
import { and, eq, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { libraries, memberships, users, type Library } from "@/lib/db/schema";
import { grantFirstAdmin, normalizeEmail } from "@/lib/invitations";
import { defaultLibrary } from "@/lib/tenancy";

/**
 * Creates the single initial library from deployment config, or returns null when the
 * database already holds any library row: an existing deployment is never changed. Only
 * name, code and slug are set, so every circulation and financial column keeps its
 * `libraries` default.
 */
export async function ensureInitialLibrary(
  db: DB,
  config: { libraryName: string; libraryCode: string },
): Promise<Library | null> {
  if (await defaultLibrary(db)) return null;
  // Slug derivation is copied from createLibrary (src/lib/actions/library.ts).
  const slug =
    config.libraryName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) ||
    config.libraryCode.toLowerCase();
  const [lib] = await db.insert(libraries).values({ name: config.libraryName, code: config.libraryCode, slug }).returning();
  return lib;
}

/**
 * Recovery path for a lost first-admin grant: gives `admin` in the default library to an
 * account that already signed in. Refuses unless the email matches INITIAL_ADMIN_EMAIL and
 * the default library has zero admins, so this can never create a second admin.
 */
export async function recoverFirstAdmin(db: DB, email: string, configEmail: string): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (normalized !== normalizeEmail(configEmail)) {
    throw new Error(`Refusing to grant admin: ${email} does not match INITIAL_ADMIN_EMAIL`);
  }
  const lib = await defaultLibrary(db);
  if (!lib) {
    throw new Error("No library exists yet; run the production bootstrap (npm run db:setup) first");
  }
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(memberships)
    .where(and(eq(memberships.libraryId, lib.id), eq(memberships.role, "admin")));
  if (count > 0) {
    throw new Error(`The default library "${lib.name}" already has an admin; change roles through the Members control`);
  }
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, normalized)).limit(1);
  if (!user) {
    throw new Error(`No account with email ${normalized} has signed in yet; they must complete one Google sign-in first`);
  }
  // The authoritative zero-admin check lives inside grantFirstAdmin's lock; this only catches a race.
  if (!(await grantFirstAdmin(db, lib.id, user.id, normalized))) {
    throw new Error(`Could not grant admin to ${normalized}: the default library already has an admin`);
  }
  return true;
}
