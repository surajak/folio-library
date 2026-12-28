import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import {
  newArrivalDeliveries,
  newArrivalDispatchBooks,
  newArrivalDispatches,
  newArrivals,
  notifications,
  pushSubscriptions,
} from "@/lib/db/schema";
import {
  istDayBounds,
  processNewArrivalNotifications,
  recordNewArrival,
} from "@/lib/new-arrivals";
import { deliverPendingPush, savePushPreferences, upsertPushSubscription } from "@/lib/push";
import { createTestDb, makeBook, makeLibrary, makeUser } from "./helpers/db";

const webpush = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ sendNotification: webpush.sendNotification }));

const dbMock = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: dbMock.getDb }));

const endpoint = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
const keys = (id: string) => ({ p256dh: `p256dh-key-${id}-abcdef`, auth: `auth-${id}-abcdef` });

const minute = 60_000;
const hour = 60 * minute;

async function addSub(db: DB, userId: string, id: string) {
  const saved = await upsertPushSubscription(db, userId, { endpoint: endpoint(id), keys: keys(id) });
  if (!saved.ok) throw new Error("subscription was not saved");
  return saved.id;
}

async function enable(db: DB, userId: string, newArrivals = true) {
  await savePushPreferences(db, userId, {
    enabled: true,
    categories: { new_arrivals: newArrivals },
  });
}

function payloadOfCall(index: number) {
  const call = webpush.sendNotification.mock.calls[index];
  return JSON.parse(call[1] as string) as { title: string; body: string; href: string; notificationId: string };
}

async function addArrival(db: DB, title: string, at: Date) {
  const book = await makeBook(db, 1, title);
  await recordNewArrival(db, book.id, at);
  return book;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "test-public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
  vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.com");
  vi.stubEnv("CRON_SECRET", "cron-secret");
  webpush.sendNotification.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
});

describe("Asia/Kolkata day boundaries", () => {
  it("starts each calendar day at 18:30 UTC", () => {
    expect(istDayBounds(new Date("2026-03-01T18:29:59.000Z"))).toEqual({
      start: new Date("2026-02-28T18:30:00.000Z"),
      end: new Date("2026-03-01T18:30:00.000Z"),
    });
    expect(istDayBounds(new Date("2026-03-01T18:30:00.000Z"))).toEqual({
      start: new Date("2026-03-01T18:30:00.000Z"),
      end: new Date("2026-03-02T18:30:00.000Z"),
    });
  });
});

describe("new arrival recording", () => {
  it("records each book once and ignores duplicates", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const book = await makeBook(db, 1, "Unique Arrival");
    const at = new Date("2026-03-01T09:00:00.000Z");

    expect(await recordNewArrival(db, book.id, at)).toBe(1);
    expect(await recordNewArrival(db, book.id, at)).toBe(0);
    const rows = await db.select().from(newArrivals).where(eq(newArrivals.bookId, book.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].createdAt).toEqual(at);
  });
});

describe("new arrival notifications", () => {
  it("sends a single-book notification with the book title and details link", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    const book = await addArrival(db, "The New Arrival", at);

    const result = await processNewArrivalNotifications(db, { now: new Date(at.getTime() + minute) });
    expect(result).toEqual({ notifications: 1, sent: 1, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(payloadOfCall(0)).toMatchObject({
      title: `New book at ${library.name}!`,
      body: "“The New Arrival” has arrived. Tap to explore the latest addition.",
      href: `/books/${book.id}`,
    });
    const [dispatch] = await db.select().from(newArrivalDispatches);
    expect(dispatch.bookCount).toBe(1);
    expect(dispatch.sentAt).toEqual(new Date(at.getTime() + minute));
  });

  it("batches multiple books into one digest linking to the latest additions", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    const b1 = await addArrival(db, "Book One", at);
    await addArrival(db, "Book Two", at);
    await addArrival(db, "Book Three", at);

    const result = await processNewArrivalNotifications(db, { now: new Date(at.getTime() + minute) });
    expect(result).toEqual({ notifications: 1, sent: 1, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(payloadOfCall(0)).toMatchObject({
      title: `New books at ${library.name}!`,
      body: "3 new books have arrived. Tap to explore the latest additions.",
      href: "/books?sort=newest",
    });
    expect(await db.select().from(newArrivalDispatchBooks)).toHaveLength(3);
    const [dispatch] = await db.select().from(newArrivalDispatches);
    expect(dispatch.bookCount).toBe(3);
    expect(await db.select().from(newArrivals).where(eq(newArrivals.bookId, b1.id))).toHaveLength(1);

    // Repeated processing never notifies the same books again.
    const replay = await processNewArrivalNotifications(db, { now: new Date(at.getTime() + 2 * minute) });
    expect(replay).toEqual({ notifications: 0, sent: 0, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("respects the New Arrivals preference without affecting other categories", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await savePushPreferences(db, user.id, {
      enabled: true,
      categories: { due_reminders: true, waitlist_available: true, new_arrivals: false },
    });
    const at = new Date("2026-03-01T09:00:00.000Z");
    await addArrival(db, "Ignored While Off", at);

    expect(await processNewArrivalNotifications(db, { now: new Date(at.getTime() + minute) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(await db.select().from(newArrivalDispatches)).toHaveLength(0);

    await savePushPreferences(db, user.id, { categories: { new_arrivals: true } });
    expect(await processNewArrivalNotifications(db, { now: new Date(at.getTime() + 2 * minute) })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("keeps due-date and waitlist reminders working when New Arrivals is disabled", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "reminder");
    await savePushPreferences(db, user.id, {
      enabled: true,
      categories: { due_reminders: true, waitlist_available: true, new_arrivals: false },
    });
    const now = new Date("2026-03-01T10:30:00.000Z");
    await addArrival(db, "No Arrival Push", new Date(now.getTime() - minute));
    await db.insert(notifications).values({
      userId: user.id,
      kind: "due_soon",
      title: "Book due soon",
      body: "Return your book.",
      href: "/loans?view=mine",
      dedupeKey: "reminder-still-works",
      createdAt: new Date(now.getTime() - minute),
    });

    expect(await processNewArrivalNotifications(db, { now })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await deliverPendingPush(db, { now })).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(payloadOfCall(0).title).toBe("Book due soon");
  });

  it("does not mark a user notified without an active browser subscription", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    await addArrival(db, "Waiting For Device", at);

    expect(await processNewArrivalNotifications(db, { now: new Date(at.getTime() + minute) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await db.select().from(newArrivalDispatches)).toHaveLength(0);

    await addSub(db, user.id, "later");
    expect(await processNewArrivalNotifications(db, { now: new Date(at.getTime() + 2 * minute) })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
  });

  it("enforces a three-hour cooldown and retains arrivals during it for the next digest", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);

    const t0 = new Date("2026-03-01T04:00:00.000Z");
    await addArrival(db, "First Book", new Date(t0.getTime() - minute));
    expect(await processNewArrivalNotifications(db, { now: t0 })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });

    await addArrival(db, "Second Book", new Date(t0.getTime() + 10 * minute));
    await addArrival(db, "Third Book", new Date(t0.getTime() + 20 * minute));

    expect(await processNewArrivalNotifications(db, { now: new Date(t0.getTime() + 2 * hour) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await processNewArrivalNotifications(db, { now: new Date(t0.getTime() + 3 * hour - 1) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);

    expect(await processNewArrivalNotifications(db, { now: new Date(t0.getTime() + 3 * hour) })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(payloadOfCall(1)).toMatchObject({
      title: `New books at ${library.name}!`,
      body: "2 new books have arrived. Tap to explore the latest additions.",
      href: "/books?sort=newest",
    });
  });

  it("allows at most three successful notifications per IST calendar day and resets at midnight", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);

    // 14:00, 17:00, 20:00 IST on 2026-03-01.
    const t0 = new Date("2026-03-01T08:30:00.000Z");
    for (let i = 0; i < 3; i++) {
      const at = new Date(t0.getTime() + i * 3 * hour);
      await addArrival(db, `Daily Book ${i + 1}`, new Date(at.getTime() - minute));
      expect(await processNewArrivalNotifications(db, { now: at })).toEqual({
        notifications: 1,
        sent: 1,
        failed: 0,
        removed: 0,
      });
    }

    // Still 23:00 IST on the same day, cooldown has passed but the daily limit is reached.
    const blockedAt = new Date(t0.getTime() + 9 * hour);
    await addArrival(db, "Blocked By Limit", new Date(blockedAt.getTime() - minute));
    expect(await processNewArrivalNotifications(db, { now: blockedAt })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(3);

    // 00:30 IST on the next day: daily count resets and cooldown has passed.
    const nextDay = new Date("2026-03-01T19:00:00.000Z");
    await addArrival(db, "Next Day Book", new Date(nextDay.getTime() - minute));
    expect(await processNewArrivalNotifications(db, { now: nextDay })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(4);
    expect(payloadOfCall(3)).toMatchObject({
      title: expect.stringContaining("New books at"),
      body: "2 new books have arrived. Tap to explore the latest additions.",
    });
  });

  it("applies limits per user rather than globally", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const alice = await makeUser(db, "member", "Alice");
    const bob = await makeUser(db, "member", "Bob");
    await addSub(db, alice.id, "alice");
    await addSub(db, bob.id, "bob");
    await enable(db, alice.id);
    await savePushPreferences(db, bob.id, {
      enabled: true,
      categories: { new_arrivals: false },
    });

    const t0 = new Date("2026-03-01T08:30:00.000Z");
    for (let i = 0; i < 3; i++) {
      const at = new Date(t0.getTime() + i * 3 * hour);
      await addArrival(db, `Alice Book ${i + 1}`, new Date(at.getTime() - minute));
      expect(await processNewArrivalNotifications(db, { now: at })).toEqual({
        notifications: 1,
        sent: 1,
        failed: 0,
        removed: 0,
      });
    }

    await enable(db, bob.id, true);
    const blockedAt = new Date(t0.getTime() + 9 * hour);
    await addArrival(db, "Fourth Book", new Date(blockedAt.getTime() - minute));
    const result = await processNewArrivalNotifications(db, { now: blockedAt });
    expect(result).toEqual({ notifications: 1, sent: 1, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(4);
    expect(webpush.sendNotification.mock.calls[3][0].endpoint).toBe(endpoint("bob"));
    expect(payloadOfCall(3)).toMatchObject({
      body: "4 new books have arrived. Tap to explore the latest additions.",
    });
  });

  it("counts one notification per user across multiple subscribed devices", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "phone");
    await addSub(db, user.id, "laptop");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    await addArrival(db, "Multi Device", at);

    expect(await processNewArrivalNotifications(db, { now: new Date(at.getTime() + minute) })).toEqual({
      notifications: 1,
      sent: 2,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(2);
    const [dispatch] = await db.select().from(newArrivalDispatches);
    expect(dispatch.sentAt).not.toBeNull();

    expect(await processNewArrivalNotifications(db, { now: new Date(at.getTime() + 2 * minute) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
  });

  it("retries failed deliveries without counting them as sent", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "flaky");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    await addArrival(db, "Retry Book", at);
    const now = new Date(at.getTime() + minute);

    webpush.sendNotification.mockRejectedValueOnce(Object.assign(new Error("Server error"), { statusCode: 500 }));
    expect(await processNewArrivalNotifications(db, { now })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 1,
      removed: 0,
    });
    const [open] = await db.select().from(newArrivalDispatches);
    expect(open.sentAt).toBeNull();
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(0);

    webpush.sendNotification.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
    expect(await processNewArrivalNotifications(db, { now })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    const [sent] = await db.select().from(newArrivalDispatches);
    expect(sent.sentAt).toEqual(now);
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(1);
  });

  it("removes expired subscriptions and keeps arrivals pending for a new subscription", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "gone");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    await addArrival(db, "Expired Book", at);
    const now = new Date(at.getTime() + minute);

    webpush.sendNotification.mockRejectedValueOnce(Object.assign(new Error("Gone"), { statusCode: 410 }));
    expect(await processNewArrivalNotifications(db, { now })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 1,
    });
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id))).toHaveLength(0);
    expect(await db.select().from(newArrivalDispatches)).toHaveLength(0);

    await addSub(db, user.id, "fresh");
    expect(await processNewArrivalNotifications(db, { now: new Date(at.getTime() + 2 * minute) })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
  });

  it("prevents duplicate sends when jobs run concurrently", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "concurrent");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    await addArrival(db, "Concurrent Book", at);
    const now = new Date(at.getTime() + minute);

    const [first, second] = await Promise.all([
      processNewArrivalNotifications(db, { now }),
      processNewArrivalNotifications(db, { now }),
    ]);
    expect(first.notifications + second.notifications).toBe(1);
    expect(first.sent + second.sent).toBe(1);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(await db.select().from(newArrivalDispatches)).toHaveLength(1);
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(1);
  });

  it("skips cleanly when VAPID keys are not configured", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);
    await addArrival(db, "No Keys", new Date("2026-03-01T09:00:00.000Z"));
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "");

    expect(await processNewArrivalNotifications(db, { now: new Date("2026-03-01T09:01:00.000Z") })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
      skipped: true,
    });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(await db.select().from(newArrivalDispatches)).toHaveLength(0);
  });
});

describe("new arrivals cron route", () => {
  it("requires the cron secret and processes each arrival once", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "cron");
    await enable(db, user.id);
    await addArrival(db, "Cron Book", new Date(Date.now() - minute));
    dbMock.getDb.mockResolvedValue(db);
    const { GET } = await import("@/app/api/cron/new-arrivals/route");

    expect((await GET(new Request("http://localhost/api/cron/new-arrivals"))).status).toBe(401);
    expect(
      (
        await GET(
          new Request("http://localhost/api/cron/new-arrivals", {
            headers: { authorization: "Bearer wrong" },
          }),
        )
      ).status,
    ).toBe(401);

    const request = new Request("http://localhost/api/cron/new-arrivals", {
      headers: { authorization: "Bearer cron-secret" },
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      newArrivals: { notifications: 1, sent: 1, failed: 0, removed: 0 },
    });

    const rerun = await GET(request);
    expect(await rerun.json()).toEqual({
      ok: true,
      newArrivals: { notifications: 0, sent: 0, failed: 0, removed: 0 },
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });
});
