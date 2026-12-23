import { sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { MODE, assertDemoOnly } from "@/lib/mode";

export async function resetDemoData(db: DB): Promise<void> {
  assertDemoOnly("resetDemoData", MODE);
  await db.execute(sql`TRUNCATE libraries, books, copies, loans, holds, fines, notifications, reviews, activity RESTART IDENTITY CASCADE`);
  await db.execute(sql`DELETE FROM users WHERE NOT is_demo`);
}
