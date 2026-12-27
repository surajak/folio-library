import { NextResponse } from "next/server";
import { publicVapidKey } from "@/lib/push";

export async function GET() {
  const publicKey = publicVapidKey();
  if (!publicKey) {
    return NextResponse.json({ error: "Push notifications are not configured." }, { status: 503 });
  }
  return NextResponse.json({ publicKey }, { headers: { "Cache-Control": "no-store" } });
}
