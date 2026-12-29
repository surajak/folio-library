import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, isNull } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import {
  newArrivalDeliveries,
  newArrivalDispatchBooks,
  newArrivalDispatches,
  newArrivals,
  notifications,
  pushSubscriptions,
  users,
} from "@/lib/db/schema";
import {
  deliverNewArrivalDispatches,
  istDayBounds,
  processNewArrivalNotifications,
  recordNewArrival,
} from "@/lib/new-arrivals";
import { deliverPendingPush, savePushPreferences, upsertPushSubscription } from "@/lib/push";
import { deliverPendingEmails, generateReminders } from "@/lib/reminders";
import { AppError } from "@/lib/errors";
import { DAY, createTestDb, makeBook, makeLibrary, makeLoan, makeUser } from "./helpers/db";

const webpush = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ sendNotification: webpush.sendNotification }));

const dbMock = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: dbMock.getDb }));

const authMock = vi.hoisted(() => ({ authorize: vi.fn() }));
vi.mock("@/lib/session", () => ({ authorize: authMock.authorize }));

const cacheMock = vi.hoisted(() => ({ revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: cacheMock.revalidatePath }));

vi.mock("@/i18n/server", () => ({
  getI18n: async () => ({ t: (key: string) => key, tk: (key: string) => key }),
}));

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

function pushCallsTo(id: string) {
  return webpush.sendNotification.mock.calls.filter(
    (call) => (call[0] as { endpoint: string }).endpoint === endpoint(id),
  );
}

async function addArrival(db: DB, title: string, at: Date) {
  const book = await makeBook(db, 1, title);
  const recorded = await recordNewArrival(db, book.id, at);
  return { book, recorded };
}

async function notificationsFor(db: DB, userId: string) {
  return db.select().from(notifications).where(eq(notifications.userId, userId));
}

async function actAs(user: { id: string; name: string | null; email: string; role: string | null }) {
  authMock.authorize.mockResolvedValue({
    id: user.id,
    name: user.name ?? "Reader",
    email: user.email,
    image: null,
    role: user.role ?? "member",
    library: undefined,
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "test-public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
  vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.com");
  vi.stubEnv("CRON_SECRET", "cron-secret");
  webpush.sendNotification.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
  authMock.authorize.mockImplementation(async () => {
    throw new AppError("errors.signInFirst");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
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

    expect(await recordNewArrival(db, book.id, at)).toEqual({ created: 1, dispatchIds: [] });
    expect(await recordNewArrival(db, book.id, at)).toEqual({ created: 0, dispatchIds: [] });
    const rows = await db.select().from(newArrivals).where(eq(newArrivals.bookId, book.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].createdAt).toEqual(at);
  });
});

describe("new arrival notifications", () => {
  it("sends the first arrival of the IST day immediately with title, author and link", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    const book = await makeBook(db, 1, "The New Arrival");

    const recorded = await recordNewArrival(db, book.id, at);
    expect(recorded.created).toBe(1);
    expect(recorded.dispatchIds).toHaveLength(1);

    const [notification] = await notificationsFor(db, user.id);
    expect(notification).toMatchObject({
      kind: "new_arrival",
      title: `New book at ${library.name}!`,
      body: "“The New Arrival” by Test Author has arrived. Tap to explore the latest addition.",
      href: `/books/${book.id}`,
      createdAt: at,
      readAt: null,
    });

    const [dispatch] = await db.select().from(newArrivalDispatches);
    expect(dispatch).toMatchObject({
      userId: user.id,
      title: notification.title,
      body: notification.body,
      href: notification.href,
      bookCount: 1,
      notificationId: notification.id,
      sentAt: at,
    });

    expect(await deliverNewArrivalDispatches(db, recorded.dispatchIds, at)).toEqual({
      sent: 1,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(payloadOfCall(0)).toEqual({
      title: notification.title,
      body: notification.body,
      href: notification.href,
      notificationId: notification.id,
    });
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(1);

    // Replaying the delivery and running the legacy daily push job never duplicate it.
    expect(await deliverNewArrivalDispatches(db, recorded.dispatchIds, at)).toEqual({
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await deliverPendingPush(db, { now: at })).toEqual({ sent: 0, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("combines a multi-book batch into one immediate notification and one push", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);
    const at = new Date("2026-03-01T09:00:00.000Z");
    const b1 = await makeBook(db, 1, "Batch Book One");
    const b2 = await makeBook(db, 1, "Batch Book Two");
    const b3 = await makeBook(db, 1, "Batch Book Three");

    const recorded = await recordNewArrival(db, [b1.id, b2.id, b3.id], at);
    expect(recorded.created).toBe(3);
    expect(recorded.dispatchIds).toHaveLength(1);

    const [notification] = await notificationsFor(db, user.id);
    expect(notification.title).toBe(`New books at ${library.name}!`);
    expect(notification.body).toContain("3 new books have arrived: ");
    expect(notification.body).toContain("“Batch Book One” by Test Author");
    expect(notification.body).toContain("“Batch Book Two” by Test Author");
    expect(notification.body).toContain("“Batch Book Three” by Test Author");
    expect(notification.body).toContain("Tap to explore the latest additions.");
    expect(notification.href).toBe("/books?sort=newest");

    expect(await deliverNewArrivalDispatches(db, recorded.dispatchIds, at)).toEqual({
      sent: 1,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(payloadOfCall(0)).toMatchObject({ title: notification.title, body: notification.body });
    expect(await db.select().from(newArrivalDispatchBooks)).toHaveLength(3);
    const [dispatch] = await db.select().from(newArrivalDispatches);
    expect(dispatch.bookCount).toBe(3);
  });

  it("queues subsequent arrivals and combines them on the next application activity", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);

    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "First Book", t0);
    expect(first.recorded.dispatchIds).toHaveLength(1);
    await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);

    const later = [
      ["Second Book", new Date(t0.getTime() + 15 * minute)],
      ["Third Book", new Date(t0.getTime() + 20 * minute)],
      ["Fourth Book", new Date(t0.getTime() + 30 * minute)],
    ] as const;
    for (const [title, at] of later) {
      const { recorded } = await addArrival(db, title, at);
      expect(recorded.dispatchIds).toEqual([]);
    }

    expect(await notificationsFor(db, user.id)).toHaveLength(1);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    const dispatches = await db.select().from(newArrivalDispatches);
    expect(dispatches).toHaveLength(2);
    const open = dispatches.find((d) => d.sentAt === null);
    expect(open).toBeDefined();
    expect(open?.notificationId).toBeNull();
    const pendingBooks = await db
      .select()
      .from(newArrivalDispatchBooks)
      .where(eq(newArrivalDispatchBooks.dispatchId, open!.id));
    expect(pendingBooks).toHaveLength(3);

    const activityAt = new Date(t0.getTime() + hour);
    expect(await processNewArrivalNotifications(db, { now: activityAt })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(payloadOfCall(1)).toMatchObject({
      title: `New books at ${library.name}!`,
      body:
        "3 new books have arrived: “Second Book” by Test Author, “Third Book” by Test Author, " +
        "“Fourth Book” by Test Author. Tap to explore the latest additions.",
      href: "/books?sort=newest",
    });

    const rows = await notificationsFor(db, user.id);
    expect(rows).toHaveLength(2);
    const combined = rows.find((row) => row.id === payloadOfCall(1).notificationId);
    expect(combined).toMatchObject({
      kind: "new_arrival",
      title: `New books at ${library.name}!`,
      href: "/books?sort=newest",
      createdAt: activityAt,
    });
    const closed = await db
      .select()
      .from(newArrivalDispatches)
      .where(eq(newArrivalDispatches.id, open!.id));
    expect(closed[0]).toMatchObject({ sentAt: activityAt, bookCount: 3, notificationId: combined!.id });

    // Further activity does not resend or recreate the digest.
    expect(await processNewArrivalNotifications(db, { now: new Date(activityAt.getTime() + minute) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(await notificationsFor(db, user.id)).toHaveLength(2);
  });

  it("processes pending arrivals independently for every eligible user", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const alice = await makeUser(db, "member", "Alice");
    const bob = await makeUser(db, "member", "Bob");
    const carol = await makeUser(db, "member", "Carol");
    const dave = await makeUser(db, "member", "Dave");

    await addSub(db, alice.id, "alice");
    await addSub(db, bob.id, "bob");
    await addSub(db, dave.id, "dave");
    await enable(db, alice.id);
    await enable(db, bob.id);
    await enable(db, carol.id); // in-app only, no subscribed browser
    await enable(db, dave.id, false);
    await upsertPushSubscription(db, dave.id, { endpoint: endpoint("dave"), keys: keys("dave") });

    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "Shared First", t0);
    expect(new Set(first.recorded.dispatchIds).size).toBe(3);
    await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(pushCallsTo("alice")).toHaveLength(1);
    expect(pushCallsTo("bob")).toHaveLength(1);
    expect(pushCallsTo("dave")).toHaveLength(0);
    for (const u of [alice, bob, carol]) expect(await notificationsFor(db, u.id)).toHaveLength(1);
    expect(await notificationsFor(db, dave.id)).toHaveLength(0);

    const second = await addArrival(db, "Shared Second", new Date(t0.getTime() + 15 * minute));
    const third = await addArrival(db, "Shared Third", new Date(t0.getTime() + 20 * minute));
    expect(second.recorded.dispatchIds).toEqual([]);
    expect(third.recorded.dispatchIds).toEqual([]);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);

    const activityAt = new Date(t0.getTime() + hour);
    expect(await processNewArrivalNotifications(db, { now: activityAt })).toEqual({
      notifications: 3,
      sent: 2,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(4);
    for (const u of [alice, bob, carol]) {
      const rows = await notificationsFor(db, u.id);
      expect(rows).toHaveLength(2);
      expect(rows.some((row) => row.body.includes("2 new books have arrived"))).toBe(true);
    }
    expect(pushCallsTo("alice")).toHaveLength(2);
    expect(pushCallsTo("bob")).toHaveLength(2);
    expect(pushCallsTo("carol")).toHaveLength(0);
    expect(await notificationsFor(db, dave.id)).toHaveLength(0);
    expect(pushCallsTo("dave")).toHaveLength(0);
  });

  it("keeps in-app notifications for users without a subscription or with push switched off", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const reader = await makeUser(db, "member", "Reader");
    const pushOff = await makeUser(db, "member", "Push Off");
    await savePushPreferences(db, pushOff.id, { enabled: false, categories: { new_arrivals: true } });
    await addSub(db, pushOff.id, "push-off");

    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "In App First", t0);
    expect(first.recorded.dispatchIds).toHaveLength(2);
    expect(await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0)).toEqual({
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await notificationsFor(db, reader.id)).toHaveLength(1);
    expect(await notificationsFor(db, pushOff.id)).toHaveLength(1);
    expect(webpush.sendNotification).not.toHaveBeenCalled();

    const second = await addArrival(db, "In App Second", new Date(t0.getTime() + 10 * minute));
    expect(second.recorded.dispatchIds).toEqual([]);
    expect(await processNewArrivalNotifications(db, { now: new Date(t0.getTime() + hour) })).toEqual({
      notifications: 2,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await notificationsFor(db, reader.id)).toHaveLength(2);
    expect(await notificationsFor(db, pushOff.id)).toHaveLength(2);
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  it("preserves pending arrivals and retries failed pushes without duplicating notifications", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "flaky");
    await enable(db, user.id);

    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "Retry Book", t0);
    webpush.sendNotification.mockRejectedValueOnce(Object.assign(new Error("Server error"), { statusCode: 500 }));
    expect(await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0)).toEqual({
      sent: 0,
      failed: 1,
      removed: 0,
    });
    expect(await notificationsFor(db, user.id)).toHaveLength(1);
    const [firstDispatch] = await db.select().from(newArrivalDispatches);
    expect(firstDispatch.sentAt).not.toBeNull();
    expect(firstDispatch.notificationId).not.toBeNull();
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(0);

    const second = await addArrival(db, "Pending Book", new Date(t0.getTime() + 15 * minute));
    expect(second.recorded.dispatchIds).toEqual([]);
    expect(await notificationsFor(db, user.id)).toHaveLength(1);
    expect(
      await db.select().from(newArrivalDispatches).where(isNull(newArrivalDispatches.sentAt)),
    ).toHaveLength(1);

    const activityAt = new Date(t0.getTime() + hour);
    expect(await processNewArrivalNotifications(db, { now: activityAt })).toEqual({
      notifications: 1,
      sent: 2,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(3);
    const rows = await notificationsFor(db, user.id);
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.body.includes("“Pending Book” by Test Author"))).toBe(true);
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(2);

    expect(await processNewArrivalNotifications(db, { now: new Date(activityAt.getTime() + minute) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(3);
    expect(await notificationsFor(db, user.id)).toHaveLength(2);
  });

  it("sends to each device once and removes only expired subscriptions", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "gone");
    await addSub(db, user.id, "fresh");
    await enable(db, user.id);
    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "Device Book", t0);

    webpush.sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint === endpoint("gone")) {
        throw Object.assign(new Error("Gone"), { statusCode: 410 });
      }
      return { statusCode: 201, body: "", headers: {} };
    });
    expect(await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0)).toEqual({
      sent: 1,
      failed: 0,
      removed: 1,
    });
    const subs = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id));
    expect(subs.map((s) => s.endpoint)).toEqual([endpoint("fresh")]);
    expect(await notificationsFor(db, user.id)).toHaveLength(1);
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(1);

    expect(await processNewArrivalNotifications(db, { now: new Date(t0.getTime() + minute) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(webpush.sendNotification.mock.calls.filter((c) => (c[0] as { endpoint: string }).endpoint === endpoint("fresh"))).toHaveLength(1);
  });

  it("deduplicates concurrent activity processing and delivery", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "concurrent");
    await enable(db, user.id);

    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "Concurrent First", t0);
    const [deliveryA, deliveryB] = await Promise.all([
      deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0),
      deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0),
    ]);
    expect(deliveryA.sent + deliveryB.sent).toBe(1);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(1);

    const second = await addArrival(db, "Concurrent Pending", new Date(t0.getTime() + 15 * minute));
    expect(second.recorded.dispatchIds).toEqual([]);
    const now = new Date(t0.getTime() + hour);
    const [firstRun, secondRun] = await Promise.all([
      processNewArrivalNotifications(db, { now }),
      processNewArrivalNotifications(db, { now }),
    ]);
    expect(firstRun.notifications + secondRun.notifications).toBe(1);
    expect(firstRun.sent + secondRun.sent).toBe(1);
    expect(firstRun.failed + secondRun.failed).toBe(0);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    expect(await notificationsFor(db, user.id)).toHaveLength(2);
    expect(await db.select().from(newArrivalDispatches)).toHaveLength(2);
    expect(await db.select().from(newArrivalDeliveries)).toHaveLength(2);
  });

  it("resets the first-of-day notification at IST midnight", async () => {
    const db = await createTestDb();
    const library = await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);

    // 23:50 IST on 2026-03-01.
    const lateDay = new Date("2026-03-01T18:20:00.000Z");
    const dayOne = await addArrival(db, "Before Midnight", lateDay);
    expect(dayOne.recorded.dispatchIds).toHaveLength(1);
    await deliverNewArrivalDispatches(db, dayOne.recorded.dispatchIds, lateDay);

    // 00:10 IST on 2026-03-02.
    const nextDay = new Date("2026-03-01T18:40:00.000Z");
    const dayTwo = await addArrival(db, "After Midnight", nextDay);
    expect(dayTwo.recorded.dispatchIds).toHaveLength(1);
    await deliverNewArrivalDispatches(db, dayTwo.recorded.dispatchIds, nextDay);

    const rows = await notificationsFor(db, user.id);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.title)).toEqual([
      `New book at ${library.name}!`,
      `New book at ${library.name}!`,
    ]);
    expect(rows.some((row) => row.body.includes("“Before Midnight” by Test Author"))).toBe(true);
    expect(rows.some((row) => row.body.includes("“After Midnight” by Test Author"))).toBe(true);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
  });

  it("keeps pending arrivals queued across IST midnight and flushes on next activity", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);

    const lateDay = new Date("2026-03-01T18:20:00.000Z");
    const first = await addArrival(db, "Day One First", lateDay);
    await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, lateDay);
    const queued = await addArrival(db, "Day One Pending", new Date(lateDay.getTime() + 5 * minute));
    expect(queued.recorded.dispatchIds).toEqual([]);

    const nextDayActivity = new Date("2026-03-01T18:40:00.000Z");
    expect(await processNewArrivalNotifications(db, { now: nextDayActivity })).toEqual({
      notifications: 1,
      sent: 1,
      failed: 0,
      removed: 0,
    });
    const rows = await notificationsFor(db, user.id);
    expect(rows).toHaveLength(2);
    expect(rows.some((row) => row.body.includes("“Day One Pending” by Test Author") && row.createdAt.getTime() === nextDayActivity.getTime())).toBe(true);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
  });

  it("respects disabled New Arrivals without backfilling after re-enable", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await savePushPreferences(db, user.id, {
      enabled: true,
      categories: { due_reminders: true, waitlist_available: true, new_arrivals: false },
    });
    const t0 = new Date("2026-03-01T09:00:00.000Z");

    const ignored = await addArrival(db, "Ignored While Off", t0);
    expect(ignored.recorded.dispatchIds).toEqual([]);
    expect(await notificationsFor(db, user.id)).toHaveLength(0);
    expect(await db.select().from(newArrivalDispatches)).toHaveLength(0);
    expect(webpush.sendNotification).not.toHaveBeenCalled();

    await savePushPreferences(db, user.id, { categories: { new_arrivals: true } });
    expect(await processNewArrivalNotifications(db, { now: new Date(t0.getTime() + hour) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await notificationsFor(db, user.id)).toHaveLength(0);
    expect(webpush.sendNotification).not.toHaveBeenCalled();

    const enabledAgain = await addArrival(db, "After Re-enable", new Date(t0.getTime() + 2 * hour));
    expect(enabledAgain.recorded.dispatchIds).toHaveLength(1);
    await deliverNewArrivalDispatches(db, enabledAgain.recorded.dispatchIds, new Date(t0.getTime() + 2 * hour));
    expect(await notificationsFor(db, user.id)).toHaveLength(1);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("clears pending arrivals when New Arrivals is disabled", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "one");
    await enable(db, user.id);
    const t0 = new Date("2026-03-01T09:00:00.000Z");

    const first = await addArrival(db, "First Of Day", t0);
    await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0);
    const pending = await addArrival(db, "Pending Before Off", new Date(t0.getTime() + 15 * minute));
    expect(pending.recorded.dispatchIds).toEqual([]);
    expect(
      await db.select().from(newArrivalDispatches).where(isNull(newArrivalDispatches.sentAt)),
    ).toHaveLength(1);

    await savePushPreferences(db, user.id, { categories: { new_arrivals: false } });
    expect(
      await db.select().from(newArrivalDispatches).where(isNull(newArrivalDispatches.sentAt)),
    ).toHaveLength(0);
    const closed = await db
      .select()
      .from(newArrivalDispatches)
      .where(eq(newArrivalDispatches.userId, user.id));
    expect(closed).toHaveLength(2);
    expect(closed.find((d) => d.notificationId === null)?.sentAt).not.toBeNull();

    await savePushPreferences(db, user.id, { categories: { new_arrivals: true } });
    expect(await processNewArrivalNotifications(db, { now: new Date(t0.getTime() + hour) })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await notificationsFor(db, user.id)).toHaveLength(1);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);

    const nextDay = new Date("2026-03-01T18:40:00.000Z");
    const afterReenable = await addArrival(db, "Next Day Book", nextDay);
    expect(afterReenable.recorded.dispatchIds).toHaveLength(1);
    await deliverNewArrivalDispatches(db, afterReenable.recorded.dispatchIds, nextDay);
    expect(await notificationsFor(db, user.id)).toHaveLength(2);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
  });

  it("keeps due-date reminders working while New Arrivals is disabled", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "reminder");
    await savePushPreferences(db, user.id, {
      enabled: true,
      categories: { due_reminders: true, waitlist_available: true, new_arrivals: false },
    });
    const now = new Date();
    const dueBook = await makeBook(db, 1, "Due Soon Book");
    await makeLoan(db, dueBook.id, user.id, 1);
    await recordNewArrival(db, (await makeBook(db, 1, "No Arrival Push")).id, new Date(now.getTime() - minute));

    expect(await generateReminders(db, now)).toEqual({ created: 1 });
    expect(await processNewArrivalNotifications(db, { now })).toEqual({
      notifications: 0,
      sent: 0,
      failed: 0,
      removed: 0,
    });
    expect(await deliverPendingPush(db, { now })).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(payloadOfCall(0).title).toContain("Due Soon Book");
  });

  it("never emails new-arrival notifications from the daily email job", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await db.update(users).set({ email: "reader@realmail.com" }).where(eq(users.id, user.id));
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "KTPS Library <library@ktps.org>");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => "" });
    vi.stubGlobal("fetch", fetchMock);

    const now = new Date("2026-03-01T10:00:00.000Z");
    await db.insert(notifications).values([
      {
        userId: user.id,
        kind: "due_soon",
        title: "Book due soon",
        body: "Return your book.",
        href: "/loans?view=mine",
        dedupeKey: "email-due",
        createdAt: now,
      },
      {
        userId: user.id,
        kind: "new_arrival",
        title: "New book",
        body: "Arrived.",
        href: "/books",
        dedupeKey: "email-arrival",
        createdAt: now,
      },
    ]);

    expect(await deliverPendingEmails(db, { since: new Date(now.getTime() - DAY) })).toEqual({
      sent: 1,
      skipped: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ subject: "Book due soon" });
    const rows = await notificationsFor(db, user.id);
    expect(rows.find((row) => row.kind === "due_soon")?.emailedAt).not.toBeNull();
    expect(rows.find((row) => row.kind === "new_arrival")?.emailedAt).toBeNull();
  });
});

describe("application activity hook", () => {
  it("requires a signed-in user and flushes pending arrivals once", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const member = await makeUser(db, "member", "Member");
    await addSub(db, member.id, "member");
    await enable(db, member.id);
    dbMock.getDb.mockResolvedValue(db);

    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "Hook First", t0);
    await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0);
    const second = await addArrival(db, "Hook Pending", new Date(t0.getTime() + 15 * minute));
    expect(second.recorded.dispatchIds).toEqual([]);

    const { processNewArrivalsActivity } = await import("@/lib/actions/new-arrivals");
    expect(await processNewArrivalsActivity()).toEqual({ ok: false, error: "errors.signInFirst" });
    expect(await notificationsFor(db, member.id)).toHaveLength(1);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);

    await actAs(member);
    cacheMock.revalidatePath.mockClear();
    expect(await processNewArrivalsActivity()).toEqual({
      ok: true,
      data: { notifications: 1, sent: 1, failed: 0, removed: 0 },
    });
    expect(cacheMock.revalidatePath).toHaveBeenCalledWith("/", "layout");
    expect(await notificationsFor(db, member.id)).toHaveLength(2);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);

    expect(await processNewArrivalsActivity()).toEqual({
      ok: true,
      data: { notifications: 0, sent: 0, failed: 0, removed: 0 },
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
  });
});

describe("book actions with new arrivals", () => {
  it("notifies on book creation and imports a batch as one notification", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const librarian = await makeUser(db, "librarian", "Librarian");
    const creatorRecipient = await makeUser(db, "member", "Creator Recipient");
    const importRecipient = await makeUser(db, "member", "Import Recipient");
    await addSub(db, creatorRecipient.id, "creator-recipient");
    await addSub(db, importRecipient.id, "import-recipient");
    await enable(db, creatorRecipient.id);
    // Keep this user out of the first event so the CSV import is their first arrival of the day.
    await savePushPreferences(db, importRecipient.id, {
      enabled: true,
      categories: { new_arrivals: false },
    });
    dbMock.getDb.mockResolvedValue(db);
    await actAs(librarian);

    const { createBook, importBooksCsv } = await import("@/lib/actions/books");
    const created = await createBook({ title: "Action Arrival", author: "Action Author", copies: 1 });
    expect(created.ok).toBe(true);
    expect(pushCallsTo("creator-recipient")).toHaveLength(1);
    expect(pushCallsTo("import-recipient")).toHaveLength(0);
    expect(JSON.parse(pushCallsTo("creator-recipient")[0][1] as string)).toMatchObject({
      title: expect.stringContaining("New book at"),
      body: expect.stringContaining("“Action Arrival” by Action Author"),
    });

    await savePushPreferences(db, importRecipient.id, { categories: { new_arrivals: true } });
    const imported = await importBooksCsv(
      "title,author,copies\nCSV One,Author One,1\nCSV Two,Author Two,2\n",
    );
    expect(imported.ok).toBe(true);
    const importPushes = pushCallsTo("import-recipient");
    expect(importPushes).toHaveLength(1);
    const importPayload = JSON.parse(importPushes[0][1] as string) as { title: string; body: string; href: string };
    expect(importPayload.title).toEqual(expect.stringContaining("New books at"));
    expect(importPayload.body).toContain("2 new books have arrived: ");
    expect(importPayload.body).toContain("“CSV One” by Author One");
    expect(importPayload.body).toContain("“CSV Two” by Author Two");
    expect(importPayload.href).toBe("/books?sort=newest");

    const recipientRows = await notificationsFor(db, importRecipient.id);
    expect(recipientRows).toHaveLength(1);
    expect(recipientRows[0].body).toContain("“CSV One” by Author One");
    expect(await db.select().from(newArrivals)).toHaveLength(3);
  });
});

describe("new arrivals cron route", () => {
  it("requires the cron secret and processes pending arrivals once when authorized", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "cron");
    await enable(db, user.id);
    const t0 = new Date("2026-03-01T09:00:00.000Z");
    const first = await addArrival(db, "Cron First", t0);
    await deliverNewArrivalDispatches(db, first.recorded.dispatchIds, t0);
    const pending = await addArrival(db, "Cron Pending", new Date(t0.getTime() + 15 * minute));
    expect(pending.recorded.dispatchIds).toEqual([]);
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
    expect(await notificationsFor(db, user.id)).toHaveLength(1);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);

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
    expect(await notificationsFor(db, user.id)).toHaveLength(2);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
  });
});
