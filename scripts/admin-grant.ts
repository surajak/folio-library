/**
 * One-off recovery: grants the first admin of the default library to INITIAL_ADMIN_EMAIL
 * after the automatic grant on sign-in was lost.
 *
 *   npm run admin:grant -- <email>
 *
 * Refuses when the email does not match INITIAL_ADMIN_EMAIL, when that account has not
 * signed in yet, or when the default library already has an admin.
 */
import "dotenv/config";
import { recoverFirstAdmin } from "../src/lib/bootstrap";
import { getDb } from "../src/lib/db/client";
import { productionConfig } from "../src/lib/mode";

async function main() {
  const email = process.argv[2];
  if (!email) {
    throw new Error("Usage: npm run admin:grant -- <email>");
  }
  const config = productionConfig();
  const db = await getDb();
  try {
    await recoverFirstAdmin(db, email, config.initialAdminEmail);
    console.log(`✓ Granted admin to ${email} in the default library`);
  } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
