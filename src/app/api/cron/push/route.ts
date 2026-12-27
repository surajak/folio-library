import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { deliverPendingPush } from "@/lib/push";

export const maxDuration = 60;

/**
 * Daily evening push job, triggered by Vercel Cron (see vercel.json) at 10:30 UTC,
 * which is 4:00 pm India time. Vercel sends `Authorization: Bearer $CRON_SECRET`.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const db = await getDb();
  const push = await deliverPendingPush(db);
  return NextResponse.json({ ok: true, push });
}
