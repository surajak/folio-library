// Browser push notifications. Kept free of `server-only` so scripts and tests can import it.
import { randomUUID } from "node:crypto";
import { and, asc, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { sendNotification } from "web-push";
import type { DB } from "@/lib/db/client";
import {
  newArrivalDispatches,
  notificationPreferences,
  notifications,
  pushDeliveries,
  pushSubscriptions,
  users,
  type Notification,
} from "@/lib/db/schema";

export const PUSH_CATEGORIES = ["due_reminders", "waitlist_available", "new_arrivals"] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];
export type PushPreferences = {
  enabled: boolean;
  categories: Record<PushCategory, boolean>;
};

export const DEFAULT_PUSH_CATEGORIES: Record<PushCategory, boolean> = {
  due_reminders: true,
  waitlist_available: true,
  new_arrivals: true,
};

const CATEGORY_BY_KIND: Partial<Record<Notification["kind"], PushCategory>> = {
  due_soon: "due_reminders",
  overdue: "due_reminders",
  hold_ready: "waitlist_available",
};

const PUSH_KINDS = Object.keys(CATEGORY_BY_KIND) as Notification["kind"][];
const PUSH_WINDOW_MS = 26 * 60 * 60 * 1000;

export function categoryForKind(kind: Notification["kind"]): PushCategory | null {
  return CATEGORY_BY_KIND[kind] ?? null;
}

export function normalizePushCategories(input: unknown): Record<PushCategory, boolean> {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  return {
    due_reminders: typeof raw.due_reminders === "boolean" ? raw.due_reminders : true,
    waitlist_available: typeof raw.waitlist_available === "boolean" ? raw.waitlist_available : true,
    new_arrivals: typeof raw.new_arrivals === "boolean" ? raw.new_arrivals : true,
  };
}

export type PushConfig = { subject: string; publicKey: string; privateKey: string };

export function publicVapidKey(): string {
  return process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() ?? "";
}

export function pushConfig(env: NodeJS.ProcessEnv = process.env): PushConfig | null {
  const publicKey = env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  return {
    subject: env.VAPID_SUBJECT?.trim() || "mailto:library@example.com",
    publicKey,
    privateKey,
  };
}

export function pushConfigured(): boolean {
  return pushConfig() !== null;
}

export async function getPushPreferences(db: DB, userId: string): Promise<PushPreferences> {
  const row = await db.query.notificationPreferences.findFirst({
    where: eq(notificationPreferences.userId, userId),
  });
  return {
    enabled: row?.enabled ?? false,
    categories: normalizePushCategories(row?.categories),
  };
}

export async function savePushPreferences(
  db: DB,
  userId: string,
  input: { enabled?: boolean; categories?: Partial<Record<PushCategory, boolean>> },
): Promise<PushPreferences> {
  const current = await getPushPreferences(db, userId);
  const categories = { ...current.categories };
  for (const key of PUSH_CATEGORIES) {
    const value = input.categories?.[key];
    if (typeof value === "boolean") categories[key] = value;
  }
  const next: PushPreferences = {
    enabled: typeof input.enabled === "boolean" ? input.enabled : current.enabled,
    categories,
  };
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for("update");
    await tx
      .insert(notificationPreferences)
      .values({ userId, enabled: next.enabled, categories: next.categories, updatedAt: now })
      .onConflictDoUpdate({
        target: notificationPreferences.userId,
        set: { enabled: next.enabled, categories: next.categories, updatedAt: now },
      });
    if (current.categories.new_arrivals && !next.categories.new_arrivals) {
      await tx
        .update(newArrivalDispatches)
        .set({ sentAt: now })
        .where(and(eq(newArrivalDispatches.userId, userId), isNull(newArrivalDispatches.sentAt)));
    }
  });
  return next;
}

const PUSH_ENDPOINT_HOSTS = new Set([
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
]);
const PUSH_ENDPOINT_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com", ".push.apple.com"];

/** Push endpoints must be HTTPS URLs from a known browser push service (no arbitrary hosts). */
export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return PUSH_ENDPOINT_HOSTS.has(host) || PUSH_ENDPOINT_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
  } catch {
    return false;
  }
}

export type PushSubscriptionPayload = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export async function upsertPushSubscription(
  db: DB,
  userId: string,
  input: PushSubscriptionPayload,
): Promise<{ ok: true; id: string } | { ok: false; error: "owned" }> {
  const now = new Date();
  const [row] = await db
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: input.endpoint,
      p256dh: input.keys.p256dh,
      auth: input.keys.auth,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { p256dh: input.keys.p256dh, auth: input.keys.auth, updatedAt: now },
      setWhere: eq(pushSubscriptions.userId, userId),
    })
    .returning({ id: pushSubscriptions.id });
  if (!row) return { ok: false, error: "owned" };
  return { ok: true, id: row.id };
}

/** Removes only the signed-in user's subscription for that endpoint. */
export async function deletePushSubscription(db: DB, userId: string, endpoint: string): Promise<boolean> {
  const [row] = await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)))
    .returning({ id: pushSubscriptions.id });
  return Boolean(row);
}

export type PushSubscriptionRecord = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

export function pushErrorStatus(err: unknown): number | undefined {
  return typeof err === "object" && err !== null && "statusCode" in err
    ? Number((err as { statusCode: unknown }).statusCode)
    : undefined;
}

export function sendWebPush(
  config: PushConfig,
  subscription: PushSubscriptionRecord,
  payload: string,
): Promise<unknown> {
  return sendNotification(
    { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    payload,
    {
      vapidDetails: config,
      TTL: 24 * 60 * 60,
      urgency: "normal",
    },
  );
}

export type PushDeliveryResult = {
  sent: number;
  failed: number;
  removed: number;
  skipped?: boolean;
};

/**
 * Daily evening job: pushes notifications created since the previous run to every device of
 * users who enabled browser notifications for that category. Delivery is claimed per
 * (notification, subscription), so re-running the job never sends the same message twice.
 */
export async function deliverPendingPush(
  db: DB,
  { now = new Date(), since = new Date(now.getTime() - PUSH_WINDOW_MS) }: { now?: Date; since?: Date } = {},
): Promise<PushDeliveryResult> {
  const config = pushConfig();
  if (!config) return { sent: 0, failed: 0, removed: 0, skipped: true };

  const result: PushDeliveryResult = { sent: 0, failed: 0, removed: 0 };
  const candidates = await db
    .select({ n: notifications, pref: notificationPreferences })
    .from(notifications)
    .leftJoin(notificationPreferences, eq(notificationPreferences.userId, notifications.userId))
    .where(
      and(
        inArray(notifications.kind, PUSH_KINDS),
        gte(notifications.createdAt, since),
        lte(notifications.createdAt, now),
      ),
    )
    .orderBy(asc(notifications.createdAt));

  for (const { n, pref } of candidates) {
    try {
      const category = categoryForKind(n.kind);
      if (!category) continue;
      if (!pref?.enabled) continue;
      if (!normalizePushCategories(pref.categories)[category]) continue;

      const subscriptions = await db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, n.userId));
      if (subscriptions.length === 0) continue;

      const payload = JSON.stringify({
        title: n.title,
        body: n.body,
        href: n.href ?? "/dashboard",
        notificationId: n.id,
      });

      for (const sub of subscriptions) {
        let claimId: string | undefined;
        try {
          const [claim] = await db
            .insert(pushDeliveries)
            .values({ notificationId: n.id, subscriptionId: sub.id })
            .onConflictDoNothing({
              target: [pushDeliveries.notificationId, pushDeliveries.subscriptionId],
            })
            .returning({ id: pushDeliveries.id });
          if (!claim) continue;
          claimId = claim.id;
          await sendWebPush(config, sub, payload);
          result.sent++;
        } catch (err) {
          const statusCode = pushErrorStatus(err);
          if (statusCode === 404 || statusCode === 410) {
            await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
            result.removed++;
          } else {
            if (claimId) await db.delete(pushDeliveries).where(eq(pushDeliveries.id, claimId));
            result.failed++;
            console.warn("[push] delivery failed", sub.id, statusCode ?? (err instanceof Error ? err.message : err));
          }
        }
      }
    } catch (err) {
      result.failed++;
      console.warn("[push] notification failed", n.id, err instanceof Error ? err.message : err);
    }
  }
  return result;
}

export type PushTestResult = PushDeliveryResult & { noSubscriptions?: boolean };

/** Sends one immediate test notification to every browser registered by the given user. */
export async function sendTestPush(db: DB, userId: string): Promise<PushTestResult> {
  const config = pushConfig();
  if (!config) return { sent: 0, failed: 0, removed: 0, skipped: true };

  const subscriptions = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  if (subscriptions.length === 0) return { sent: 0, failed: 0, removed: 0, noSubscriptions: true };

  const result: PushTestResult = { sent: 0, failed: 0, removed: 0 };
  const payload = JSON.stringify({
    title: "Folio test notification",
    body: "Browser notifications are working on this device.",
    href: "/account",
    notificationId: `test-${randomUUID()}`,
  });

  for (const sub of subscriptions) {
    try {
      await sendWebPush(config, sub, payload);
      result.sent++;
    } catch (err) {
      const statusCode = pushErrorStatus(err);
      if (statusCode === 404 || statusCode === 410) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
        result.removed++;
      } else {
        result.failed++;
        console.warn("[push] test delivery failed", sub.id, statusCode ?? (err instanceof Error ? err.message : err));
      }
    }
  }
  return result;
}
