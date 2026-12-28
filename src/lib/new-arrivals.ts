import { and, asc, eq, gte, isNotNull, isNull, lt, lte, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import {
  books,
  libraries,
  newArrivalDeliveries,
  newArrivalDispatchBooks,
  newArrivalDispatches,
  newArrivals,
  notificationPreferences,
  notifications,
  pushSubscriptions,
  users,
  type NewArrivalDispatch,
} from "@/lib/db/schema";
import {
  normalizePushCategories,
  pushConfig,
  pushErrorStatus,
  sendWebPush,
  type PushConfig,
} from "@/lib/push";
import { notify } from "@/lib/reminders";
import { english, stored, type StoredText } from "@/i18n/stored";

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const PUSH_RETRY_WINDOW_MS = DAY_MS;

/** Calendar-day bounds in Asia/Kolkata (fixed UTC+05:30 offset, no daylight saving). */
export function istDayBounds(now: Date): { start: Date; end: Date } {
  const shifted = now.getTime() + IST_OFFSET_MS;
  const start = Math.floor(shifted / DAY_MS) * DAY_MS - IST_OFFSET_MS;
  return { start: new Date(start), end: new Date(start + DAY_MS) };
}

export type NewArrivalPushResult = {
  notifications: number;
  sent: number;
  failed: number;
  removed: number;
  skipped?: boolean;
};

export type NewArrivalDeliveryResult = {
  sent: number;
  failed: number;
  removed: number;
  skipped?: boolean;
};

export type NewArrivalRecording = {
  created: number;
  dispatchIds: string[];
};

type ArrivalRecord = {
  id: string;
  bookId: string;
  createdAt: Date;
};

type DigestBook = {
  arrivalId: string;
  bookId: string;
  title: string;
  author: string;
};

type Digest = {
  title: StoredText;
  body: StoredText;
  titleText: string;
  bodyText: string;
  href: string;
  bookCount: number;
};

function bookSummary(pending: DigestBook[]) {
  const shown = pending.slice(0, 5).map((book) => `“${book.title}” by ${book.author}`);
  if (pending.length > shown.length) shown.push(`+${pending.length - shown.length} more`);
  return shown.join(", ");
}

function buildDigest(libraryName: string, pending: DigestBook[]): Digest {
  if (pending.length === 1) {
    const only = pending[0];
    const title = stored("notify.newArrival.titleSingle", { library: libraryName });
    const body = stored("notify.newArrival.bodySingle", { title: only.title, author: only.author });
    return {
      title,
      body,
      titleText: english(title),
      bodyText: english(body),
      href: `/books/${only.bookId}`,
      bookCount: 1,
    };
  }
  const title = stored("notify.newArrival.titleMultiple", { library: libraryName });
  const body = stored("notify.newArrival.bodyMultiple", { count: pending.length, books: bookSummary(pending) });
  return {
    title,
    body,
    titleText: english(title),
    bodyText: english(body),
    href: "/books?sort=newest",
    bookCount: pending.length,
  };
}

async function libraryNameFor(tx: Executor): Promise<string> {
  const [library] = await tx
    .select({ name: libraries.name })
    .from(libraries)
    .orderBy(asc(libraries.createdAt), asc(libraries.id))
    .limit(1);
  return library?.name?.trim() || "Folio Library";
}

async function lockUser(tx: Executor, userId: string) {
  const [user] = await tx
    .select({ id: users.id, role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .for("update");
  return user ?? null;
}

async function findOpenDispatch(tx: Executor, userId: string) {
  const [open] = await tx
    .select()
    .from(newArrivalDispatches)
    .where(and(eq(newArrivalDispatches.userId, userId), isNull(newArrivalDispatches.sentAt)))
    .limit(1);
  return open;
}

async function createOpenDispatch(tx: Executor, userId: string, now: Date) {
  const [created] = await tx
    .insert(newArrivalDispatches)
    .values({ userId, title: "", body: "", href: "", bookCount: 0, createdAt: now })
    .returning();
  return created;
}

async function attachArrivals(tx: Executor, dispatchId: string, userId: string, arrivalIds: string[]) {
  const ids = [...new Set(arrivalIds)];
  if (ids.length === 0) return;
  await tx
    .insert(newArrivalDispatchBooks)
    .values(ids.map((arrivalId) => ({ dispatchId, arrivalId, userId })))
    .onConflictDoNothing();
}

async function listDispatchBooks(tx: Executor, dispatchId: string): Promise<DigestBook[]> {
  return tx
    .select({
      arrivalId: newArrivals.id,
      bookId: books.id,
      title: books.title,
      author: books.author,
    })
    .from(newArrivalDispatchBooks)
    .innerJoin(newArrivals, eq(newArrivals.id, newArrivalDispatchBooks.arrivalId))
    .innerJoin(books, eq(books.id, newArrivals.bookId))
    .where(eq(newArrivalDispatchBooks.dispatchId, dispatchId))
    .orderBy(asc(newArrivals.createdAt), asc(newArrivals.id));
}

async function createDispatchNotification(
  tx: Executor,
  dispatch: NewArrivalDispatch,
  pending: DigestBook[],
  now: Date,
  libraryName: string,
): Promise<NewArrivalDispatch | null> {
  const digest = buildDigest(libraryName, pending);
  const dedupeKey = `new_arrival:${dispatch.id}`;
  const inserted = await notify(tx, {
    userId: dispatch.userId,
    kind: "new_arrival",
    title: digest.title,
    body: digest.body,
    href: digest.href,
    createdAt: now,
    dedupeKey,
  });
  const notification =
    inserted ??
    (
      await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(eq(notifications.dedupeKey, dedupeKey))
        .limit(1)
    )[0];
  if (!notification) return null;

  const [updated] = await tx
    .update(newArrivalDispatches)
    .set({
      title: digest.titleText,
      body: digest.bodyText,
      href: digest.href,
      bookCount: digest.bookCount,
      notificationId: notification.id,
      sentAt: now,
    })
    .where(and(eq(newArrivalDispatches.id, dispatch.id), isNull(newArrivalDispatches.sentAt)))
    .returning();
  return updated ?? null;
}

async function queueArrivals(tx: Executor, arrivals: ArrivalRecord[], now: Date): Promise<{ dispatchIds: string[] }> {
  if (arrivals.length === 0) return { dispatchIds: [] };
  const libraryName = await libraryNameFor(tx);
  const candidates = await tx
    .select({ userId: users.id })
    .from(users)
    .leftJoin(notificationPreferences, eq(notificationPreferences.userId, users.id))
    .where(
      and(
        isNotNull(users.role),
        sql`(${notificationPreferences.categories} ->> 'new_arrivals') is distinct from 'false'`,
      ),
    );

  const dispatchIds: string[] = [];
  const { start, end } = istDayBounds(now);
  for (const { userId } of candidates) {
    const locked = await lockUser(tx, userId);
    if (!locked?.role) continue;
    const [pref] = await tx
      .select({ categories: notificationPreferences.categories })
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, userId))
      .limit(1);
    if (!normalizePushCategories(pref?.categories).new_arrivals) continue;

    const [today] = await tx
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          eq(notifications.kind, "new_arrival"),
          gte(notifications.createdAt, start),
          lt(notifications.createdAt, end),
        ),
      )
      .limit(1);

    let open = await findOpenDispatch(tx, userId);
    if (!open) open = await createOpenDispatch(tx, userId, now);
    await attachArrivals(tx, open.id, userId, arrivals.map((arrival) => arrival.id));

    if (!today) {
      const pending = await listDispatchBooks(tx, open.id);
      const completed = await createDispatchNotification(tx, open, pending, now, libraryName);
      if (completed) dispatchIds.push(completed.id);
    }
  }
  return { dispatchIds };
}

/** Records newly added books once and queues the first notification or pending digest per user. */
export async function recordNewArrival(
  tx: Executor,
  bookIds: string | string[],
  now = new Date(),
): Promise<NewArrivalRecording> {
  const ids = [...new Set(Array.isArray(bookIds) ? bookIds : [bookIds])];
  if (ids.length === 0) return { created: 0, dispatchIds: [] };
  const rows = await tx
    .insert(newArrivals)
    .values(ids.map((bookId) => ({ bookId, createdAt: now })))
    .onConflictDoNothing({ target: newArrivals.bookId })
    .returning({ id: newArrivals.id, bookId: newArrivals.bookId, createdAt: newArrivals.createdAt });
  if (rows.length === 0) return { created: 0, dispatchIds: [] };
  const { dispatchIds } = await queueArrivals(tx, rows, now);
  return { created: rows.length, dispatchIds };
}

async function deliverDispatchPush(
  db: DB,
  config: PushConfig,
  dispatchId: string,
  now: Date,
  result: NewArrivalDeliveryResult,
): Promise<void> {
  const [dispatch] = await db
    .select()
    .from(newArrivalDispatches)
    .where(eq(newArrivalDispatches.id, dispatchId))
    .limit(1);
  if (!dispatch?.sentAt || !dispatch.notificationId) return;

  const [pref] = await db
    .select({ enabled: notificationPreferences.enabled, categories: notificationPreferences.categories })
    .from(notificationPreferences)
    .where(eq(notificationPreferences.userId, dispatch.userId))
    .limit(1);
  if (!pref?.enabled || !normalizePushCategories(pref.categories).new_arrivals) return;

  const subscriptions = await db
    .select()
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.userId, dispatch.userId));
  if (subscriptions.length === 0) return;

  const payload = JSON.stringify({
    title: dispatch.title,
    body: dispatch.body,
    href: dispatch.href || "/dashboard",
    notificationId: dispatch.notificationId,
  });

  for (const sub of subscriptions) {
    let claimId: string | undefined;
    try {
      const [claim] = await db
        .insert(newArrivalDeliveries)
        .values({ dispatchId: dispatch.id, subscriptionId: sub.id, sentAt: now })
        .onConflictDoNothing({
          target: [newArrivalDeliveries.dispatchId, newArrivalDeliveries.subscriptionId],
        })
        .returning({ id: newArrivalDeliveries.id });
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
        if (claimId) await db.delete(newArrivalDeliveries).where(eq(newArrivalDeliveries.id, claimId));
        result.failed++;
        console.warn("[new-arrivals] delivery failed", sub.id, statusCode ?? (err instanceof Error ? err.message : err));
      }
    }
  }
}

/** Delivers pending browser pushes for dispatches whose in-app notification already exists. */
export async function deliverNewArrivalDispatches(
  db: DB,
  dispatchIds: string[],
  now = new Date(),
): Promise<NewArrivalDeliveryResult> {
  const config = pushConfig();
  if (!config) return { sent: 0, failed: 0, removed: 0, skipped: true };
  const result: NewArrivalDeliveryResult = { sent: 0, failed: 0, removed: 0 };
  for (const dispatchId of new Set(dispatchIds)) {
    try {
      await deliverDispatchPush(db, config, dispatchId, now, result);
    } catch (err) {
      result.failed++;
      console.warn("[new-arrivals] dispatch delivery failed", dispatchId, err instanceof Error ? err.message : err);
    }
  }
  return result;
}

async function retryPendingNewArrivalPushes(
  db: DB,
  config: PushConfig,
  now: Date,
  result: NewArrivalDeliveryResult,
): Promise<void> {
  const cutoff = new Date(now.getTime() - PUSH_RETRY_WINDOW_MS);
  const pending = await db
    .select({ id: newArrivalDispatches.id })
    .from(newArrivalDispatches)
    .innerJoin(pushSubscriptions, eq(pushSubscriptions.userId, newArrivalDispatches.userId))
    .innerJoin(notificationPreferences, eq(notificationPreferences.userId, newArrivalDispatches.userId))
    .where(
      and(
        isNotNull(newArrivalDispatches.notificationId),
        isNotNull(newArrivalDispatches.sentAt),
        gte(newArrivalDispatches.sentAt, cutoff),
        lte(newArrivalDispatches.sentAt, now),
        eq(notificationPreferences.enabled, true),
        sql`(${notificationPreferences.categories} ->> 'new_arrivals') is distinct from 'false'`,
        sql`not exists (
          select 1 from "new_arrival_deliveries" "nad"
          where "nad"."dispatch_id" = ${newArrivalDispatches.id}
            and "nad"."subscription_id" = ${pushSubscriptions.id}
        )`,
      ),
    )
    .groupBy(newArrivalDispatches.id)
    .limit(100);

  for (const { id } of pending) {
    try {
      await deliverDispatchPush(db, config, id, now, result);
    } catch (err) {
      result.failed++;
      console.warn("[new-arrivals] retry failed", id, err instanceof Error ? err.message : err);
    }
  }
}

async function flushOpenDispatch(
  db: DB,
  dispatchId: string,
  now: Date,
  libraryName: string,
): Promise<NewArrivalDispatch | null> {
  return db.transaction(async (tx) => {
    const [lookup] = await tx
      .select({ userId: newArrivalDispatches.userId })
      .from(newArrivalDispatches)
      .where(eq(newArrivalDispatches.id, dispatchId))
      .limit(1);
    if (!lookup) return null;
    const locked = await lockUser(tx, lookup.userId);
    if (!locked) return null;

    const [dispatch] = await tx
      .select()
      .from(newArrivalDispatches)
      .where(eq(newArrivalDispatches.id, dispatchId))
      .for("update");
    if (!dispatch || dispatch.sentAt) return null;

    const pending = await listDispatchBooks(tx, dispatchId);
    if (pending.length === 0) {
      await tx
        .delete(newArrivalDispatches)
        .where(and(eq(newArrivalDispatches.id, dispatchId), isNull(newArrivalDispatches.sentAt)));
      return null;
    }
    if (!locked.role) {
      await tx
        .update(newArrivalDispatches)
        .set({ sentAt: now, bookCount: pending.length })
        .where(and(eq(newArrivalDispatches.id, dispatchId), isNull(newArrivalDispatches.sentAt)));
      return null;
    }

    const [pref] = await tx
      .select({ categories: notificationPreferences.categories })
      .from(notificationPreferences)
      .where(eq(notificationPreferences.userId, dispatch.userId))
      .limit(1);
    if (!normalizePushCategories(pref?.categories).new_arrivals) {
      await tx
        .update(newArrivalDispatches)
        .set({ sentAt: now, bookCount: pending.length })
        .where(and(eq(newArrivalDispatches.id, dispatchId), isNull(newArrivalDispatches.sentAt)));
      return null;
    }

    return createDispatchNotification(tx, dispatch, pending, now, libraryName);
  });
}

/**
 * Application-activity processor: flushes queued new-arrival digests into in-app notifications,
 * then pushes them (and retries earlier failed device deliveries) safely under concurrency.
 */
export async function processNewArrivalNotifications(
  db: DB,
  { now = new Date() }: { now?: Date } = {},
): Promise<NewArrivalPushResult> {
  const result: NewArrivalPushResult = { notifications: 0, sent: 0, failed: 0, removed: 0 };
  const config = pushConfig();
  if (config) await retryPendingNewArrivalPushes(db, config, now, result);

  const libraryName = await libraryNameFor(db);
  const openDispatches = await db
    .select({ id: newArrivalDispatches.id })
    .from(newArrivalDispatches)
    .where(isNull(newArrivalDispatches.sentAt))
    .orderBy(asc(newArrivalDispatches.createdAt), asc(newArrivalDispatches.id))
    .limit(200);

  const completedIds: string[] = [];
  for (const { id } of openDispatches) {
    try {
      const completed = await flushOpenDispatch(db, id, now, libraryName);
      if (completed) {
        result.notifications++;
        completedIds.push(completed.id);
      }
    } catch (err) {
      result.failed++;
      console.warn("[new-arrivals] pending processing failed", id, err instanceof Error ? err.message : err);
    }
  }

  if (!config) return { ...result, skipped: true };
  for (const id of completedIds) {
    try {
      await deliverDispatchPush(db, config, id, now, result);
    } catch (err) {
      result.failed++;
      console.warn("[new-arrivals] dispatch delivery failed", id, err instanceof Error ? err.message : err);
    }
  }
  return result;
}
