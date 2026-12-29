import { NextResponse } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { deletePushSubscription, isPushEndpoint, upsertPushSubscription } from "@/lib/push";
import { getCurrentUser } from "@/lib/session";

const SubscriptionBody = z.object({
  endpoint: z
    .string()
    .max(2048)
    .refine(isPushEndpoint, "Invalid push endpoint."),
  keys: z.object({
    p256dh: z.string().min(16).max(512),
    auth: z.string().min(8).max(256),
  }),
});

const DeleteBody = z.object({
  endpoint: z.string().min(1).max(2048),
});

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = SubscriptionBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid subscription." }, { status: 400 });

  const db = await getDb();
  const saved = await upsertPushSubscription(db, user.id, parsed.data);
  if (!saved.ok) {
    return NextResponse.json({ error: "This browser subscription belongs to another account." }, { status: 409 });
  }
  return NextResponse.json({ ok: true, id: saved.id });
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const parsed = DeleteBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid subscription." }, { status: 400 });

  const db = await getDb();
  const deleted = await deletePushSubscription(db, user.id, parsed.data.endpoint);
  return NextResponse.json({ ok: true, deleted });
}
