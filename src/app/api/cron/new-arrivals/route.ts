import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { processNewArrivalNotifications } from "@/lib/new-arrivals";

export const maxDuration = 60;

/**
 * New-arrival digest job. Vercel Cron sends `Authorization: Bearer $CRON_SECRET`.
 * Eligibility (three-hour interval and three-per-IST-day limit) is enforced server-side.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = await getDb();
  const newArrivals = await processNewArrivalNotifications(db);
  return NextResponse.json({ ok: true, newArrivals });
}
