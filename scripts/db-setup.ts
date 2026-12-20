/**
 * Prepares the database: applies migrations, then seeds demo data if the catalogue
 * is empty.  Pass --reset to wipe everything and re-seed.
 *
 *   npm run db:setup            # migrate + seed if empty
 *   npm run db:reset            # wipe + re-seed
 *
 * In production (FOLIO_MODE=production) demo seeding is skipped: after migrations the one
 * initial library is created from config and nothing else is touched.
 *
 * Uses DATABASE_URL when set (e.g. Neon), otherwise the local embedded database.
 */
import "dotenv/config";
import path from "node:path";
// Imported first so an invalid FOLIO_MODE throws before any database module is even loaded.
import { isDemoMode, isProduction, productionConfig } from "../src/lib/mode";
import { ensureInitialLibrary } from "../src/lib/bootstrap";
import { getDb } from "../src/lib/db/client";

async function main() {
  const reset = process.argv.includes("--reset");
  // Production config is validated up front so a missing value fails the build before any migration runs.
  const config = isProduction ? productionConfig() : null;
  const url = process.env.DATABASE_URL;

  // Serverless hosts have a read-only, throwaway filesystem: the embedded database
  // cannot work there, so fail the build loudly instead of shipping a broken site.
  if (!url && process.env.VERCEL) {
    throw new Error(
      "DATABASE_URL is not set. Add your Postgres connection string (e.g. Neon) in " +
        "Vercel → Project → Settings → Environment Variables, then redeploy.",
    );
  }

  if (url) {
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { migrate } = await import("drizzle-orm/postgres-js/migrator");
    const postgres = (await import("postgres")).default;
    const client = postgres(url, { max: 1, prepare: false });
    await migrate(drizzle(client), { migrationsFolder: path.join(process.cwd(), "drizzle") });
    await client.end();
    console.log("✓ Migrations applied");
  }

  // For PGlite, getDb() migrates and seeds-if-empty on its own.
  const db = await getDb();

  if (config) {
    // Production: create the one initial library from config, then stop. No demo data is
    // ever seeded and existing deployments are left untouched.
    const lib = await ensureInitialLibrary(db, { libraryName: config.libraryName, libraryCode: config.libraryCode });
    console.log(lib ? `✓ Created initial library "${lib.name}" (${lib.code})` : "✓ Library bootstrap skipped, existing database unchanged");
    process.exit(0);
  }

  if (!isDemoMode) throw new Error("Demo seed refused in production mode");
  const { seedDemo, seedDemoIfEmpty } = await import("../src/demo/seed");
  if (reset) {
    await seedDemo(db);
  } else {
    await seedDemoIfEmpty(db);
  }
  const result = reset ? { reset: true } : { seeded: true };
  console.log(result ? `✓ Seeded ${JSON.stringify(result)}` : "✓ Database already has data, skipped seeding");
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
