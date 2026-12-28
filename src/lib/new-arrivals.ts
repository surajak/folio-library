import { and, asc, desc, eq, gte, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import {
  books,
  libraries,
  newArrivalDeliveries,
  newArrivalDispatchBooks,
  newArrivalDispatches,
  newArrivals,
  notificationPreferences,
  pushSubscriptions,
  type NewArrivalDispatch,
  type PushSubscription,
} from "@/lib/db/schema";
import {
  normalizePushCategories,
  pushConfig,
  pushErrorStatus,
  sendWebPush,
  type PushConfig,
} from "@/lib/push";

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

export const NEW_ARRIVAL_COOLDOWN_MS = 3 * 60 * 60 * 1000;
export const NEW_ARRIVAL_DAILY_LIMIT = 3;

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar-day bounds in Asia/Kolkata (fixed UTC+05:30 offset, no daylight saving). */
export function istDayBounds(now: Date): { start: Date; end: Date } {
  const shifted = now.getTime() + IST_OFFSET_MS;
  const start = Math.floor(shifted / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  return { start: new Date(start), end: new Date(start + DAY_MS) };
}

/** Records newly added books once; repeated calls for the same book are ignored. */
export async function recordNewArrival(
  tx: Executor,
  bookIds: string | string[],
  now = new Date(),
): Promise<number> {
  const ids = [...new Set(Array.isArray(bookIds) ? bookIds : [bookIds])];
  if (ids.length === 0) return 0;
  const rows = await tx
    .insert(newArrivals)
    .values(ids.map((bookId) => ({ bookId, createdAt: now })))
    .onConflictDoNothing({ target: newArrivals.bookId })
    .returning({ id: newArrivals.id });
  return rows.length;
}

export type NewArrivalPushResult = {
  notifications: number;
  sent: number;
  failed: number;
  removed: number;
  skipped?: boolean;
};

type PreparedDispatch = {
  dispatch: NewArrivalDispatch;
  subscriptions: PushSubscription[];
};

type PendingArrival = {
  arrivalId: string;
  bookId: string;
  title: string;
};

function buildDigest(libraryName: string, pending: PendingArrival[]) {
  if (pending.length === 1) {
    const only = pending[0];
    return {
      title: `New book at ${libraryName}!`,
      body: `“${only.title}” has arrived. Tap to explore the latest addition.`,
      href: `/books/${only.bookId}`,
      bookCount: 1,
    };
  }
  return {
    title: `New books at ${libraryName}!`,
    body: `${pending.length} new books have arrived. Tap to explore the latest additions.`,
    href: "/books?sort=newest",
    bookCount: pending.length,
  };
}

async function prepareUserDispatch(
  tx: Tx,
  userId: string,
  now: Date,
  libraryName: string,
): Promise<PreparedDispatch | null> {
  const [pref] = await tx
    .select()
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, userId))
    .for("update");
  if (!pref?.enabled || !normalizePushCategories(pref.categories).new_arrivals) return null;

  const subscriptions = await tx.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId));
  if (subscriptions.length === 0) return null;

  const [lastSent] = await tx
    .select({ sentAt: newArrivalDispatches.sentAt })
    .from(newArrivalDispatches)
    .where(and(eq(newArrivalDispatches.userId, userId), isNotNull(newArrivalDispatches.sentAt)))
    .orderBy(desc(newArrivalDispatches.sentAt))
    .limit(1);
  if (lastSent?.sentAt && now.getTime() - lastSent.sentAt.getTime() < NEW_ARRIVAL_COOLDOWN_MS) return null;

  const { start, end } = istDayBounds(now);
  const sentToday = await tx
    .select({ id: newArrivalDispatches.id })
    .from(newArrivalDispatches)
    .where(
      and(
        eq(newArrivalDispatches.userId, userId),
        isNotNull(newArrivalDispatches.sentAt),
        gte(newArrivalDispatches.sentAt, start),
        lt(newArrivalDispatches.sentAt, end),
      ),
    );
  if (sentToday.length >= NEW_ARRIVAL_DAILY_LIMIT) return null;

  const [open] = await tx
    .select()
    .from(newArrivalDispatches)
    .where(and(eq(newArrivalDispatches.userId, userId), isNull(newArrivalDispatches.sentAt)))
    .limit(1);
  if (open) return { dispatch: open, subscriptions };

  const pending = await tx
    .select({ arrivalId: newArrivals.id, bookId: books.id, title: books.title })
    .from(newArrivals)
    .innerJoin(books, eq(books.id, newArrivals.bookId))
    .leftJoin(
      newArrivalDispatchBooks,
      and(
        eq(newArrivalDispatchBooks.arrivalId, newArrivals.id),
        eq(newArrivalDispatchBooks.userId, userId),
      ),
    )
    .where(and(isNull(newArrivalDispatchBooks.id), lte(newArrivals.createdAt, now)))
    .orderBy(asc(newArrivals.createdAt), asc(newArrivals.id));
  if (pending.length === 0) return null;

  const digest = buildDigest(libraryName, pending);
  const [created] = await tx
    .insert(newArrivalDispatches)
    .values({
      userId,
      title: digest.title,
      body: digest.body,
      href: digest.href,
      bookCount: digest.bookCount,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!created) return null;

  await tx
    .insert(newArrivalDispatchBooks)
    .values(pending.map((item) => ({ dispatchId: created.id, arrivalId: item.arrivalId, userId })))
    .onConflictDoNothing();

  return { dispatch: created, subscriptions };
}

async function deliverDispatch(
  db: DB,
  config: PushConfig,
  userId: string,
  { dispatch, subscriptions }: PreparedDispatch,
  now: Date,
  result: NewArrivalPushResult,
): Promise<void> {
  const payload = JSON.stringify({
    title: dispatch.title,
    body: dispatch.body,
    href: dispatch.href,
    notificationId: dispatch.id,
  });
  let dispatchSent = false;

  for (const sub of subscriptions) {
    let claimId: string | undefined;
    try {
      const [claim] = await db
        .insert(newArrivalDeliveries)
        .values({ dispatchId: dispatch.id, subscriptionId: sub.id })
        .onConflictDoNothing({
          target: [newArrivalDeliveries.dispatchId, newArrivalDeliveries.subscriptionId],
        })
        .returning({ id: newArrivalDeliveries.id });
      if (!claim) continue;
      claimId = claim.id;
      await sendWebPush(config, sub, payload);
      result.sent++;
      const [marked] = await db
        .update(newArrivalDispatches)
        .set({ sentAt: now })
        .where(and(eq(newArrivalDispatches.id, dispatch.id), isNull(newArrivalDispatches.sentAt)))
        .returning({ id: newArrivalDispatches.id });
      if (marked) {
        dispatchSent = true;
        result.notifications++;
      }
    } catch (err) {
      const statusCode = pushErrorStatus(err);
      if (statusCode === 404 || statusCode === 410) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
        result.removed++;
      } else {
        if (claimId) await db.delete(newArrivalDeliveries).where(eq(newArrivalDeliveries.id, claimId));
        result.failed++;
        console.warn("[new-arrivals] delivery failed", sub.id, statusCode ?? (err instanceof Error ? err.message : err));
      }
    }
  }

  if (!dispatchSent) {
    const remaining = await db
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId));
    if (remaining.length === 0) {
      await db
        .delete(newArrivalDispatches)
        .where(and(eq(newArrivalDispatches.id, dispatch.id), isNull(newArrivalDispatches.sentAt)));
    }
  }
}

/**
 * Batches pending new arrivals into one digest per eligible user, respecting a three-hour
 * minimum interval and at most three successful notifications per IST calendar day.
 */
export async function processNewArrivalNotifications(
  db: DB,
  { now = new Date() }: { now?: Date } = {},
): Promise<NewArrivalPushResult> {
  const config = pushConfig();
  if (!config) return { notifications: 0, sent: 0, failed: 0, removed: 0, skipped: true };

  const result: NewArrivalPushResult = { notifications: 0, sent: 0, failed: 0, removed: 0 };
  const [library] = await db
    .select({ name: libraries.name })
    .from(libraries)
    .orderBy(asc(libraries.createdAt), asc(libraries.id))
    .limit(1);
  const libraryName = library?.name?.trim() || "Folio Library";

  const candidates = await db
    .select({ userId: notificationPreferences.userId })
    .from(notificationPreferences)
    .where(
      and(
        eq(notificationPreferences.enabled, true),
        sql`(${notificationPreferences.categories} ->> 'new_arrivals') is distinct from 'false'`,
      ),
    );

  for (const { userId } of candidates) {
    try {
      const prepared = await db.transaction((tx) => prepareUserDispatch(tx, userId, now, libraryName));
      if (!prepared) continue;
      await deliverDispatch(db, config, userId, prepared, now, result);
    } catch (err) {
      result.failed++;
      console.warn("[new-arrivals] user processing failed", err instanceof Error ? err.message : err);
    }
  }

  return result;
}
