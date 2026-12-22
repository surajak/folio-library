import { NextResponse } from "next/server";
import { isDemoMode } from "@/lib/mode";
import { getDb } from "@/lib/db/client";
import { resetDemoData } from "@/demo/reset";
import { seedDemo } from "@/demo/seed";
import { cancelOrphanedRequests, expireLapsedRequests } from "@/lib/borrow-requests";
import { cancelClosedLoanReturnRequests, expireLapsedReturnRequests } from "@/lib/return-requests";
import { deliverPendingEmails, generateReminders, pruneNotifications } from "@/lib/reminders";

export const maxDuration = 60;

/**
 * Daily job, triggered by Vercel Cron (see vercel.json) at 04:00 UTC.
 *  1. Demo deployments: restore the sample data so every reviewer starts clean.
 *  2. Expire lapsed borrowing requests and close orphaned ones.
 *  3. Create "due soon" and overdue reminders, then email them if email is configured.
 * Vercel sends `Authorization: Bearer $CRON_SECRET`; anything else is rejected.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = await getDb();
  const result: Record<string, unknown> = {};

  if (isDemoMode && process.env.DEMO_RESET !== "false") {
    await resetDemoData(db);
    await seedDemo(db);
    result.demoReset = true;
  }

  result.expiredRequests = await expireLapsedRequests(db);
  result.cancelledRequests = await cancelOrphanedRequests(db);
  result.expiredReturnRequests = await expireLapsedReturnRequests(db);
  result.cancelledReturnRequests = await cancelClosedLoanReturnRequests(db);

  result.reminders = await generateReminders(db);
  result.emails = await deliverPendingEmails(db);
  await pruneNotifications(db);

  return NextResponse.json({ ok: true, ...result });
}
