import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import {
  notificationPreferences,
  notifications,
  pushDeliveries,
  pushSubscriptions,
  type User,
} from "@/lib/db/schema";
import {
  deletePushSubscription,
  deliverPendingPush,
  getPushPreferences,
  isPushEndpoint,
  savePushPreferences,
  sendTestPush,
  upsertPushSubscription,
} from "@/lib/push";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";

const webpush = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ sendNotification: webpush.sendNotification }));

const dbMock = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: dbMock.getDb }));

const authMock = vi.hoisted(() => ({ getCurrentUser: vi.fn() }));
vi.mock("@/lib/session", () => ({ getCurrentUser: authMock.getCurrentUser }));

const endpoint = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
const keys = (id: string) => ({ p256dh: `p256dh-key-${id}-abcdef`, auth: `auth-${id}-abcdef` });

async function addSub(db: DB, userId: string, id: string) {
  const saved = await upsertPushSubscription(db, userId, { endpoint: endpoint(id), keys: keys(id) });
  if (!saved.ok) throw new Error("subscription was not saved");
  return saved.id;
}

async function addNotification(
  db: DB,
  userId: string,
  kind: "due_soon" | "overdue" | "hold_ready" | "fine",
  dedupeKey: string,
  createdAt: Date,
  title = "Book reminder",
) {
  const [row] = await db
    .insert(notifications)
    .values({
      userId,
      kind,
      title,
      body: "Return your book at the library.",
      href: "/loans?view=mine",
      dedupeKey,
      createdAt,
    })
    .returning();
  return row;
}

function currentUser(db: DB, user: User) {
  const library = undefined as never;
  return { id: user.id, name: user.name ?? "Reader", email: user.email, image: null, role: user.role ?? "member", library };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "test-public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
  vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.com");
  vi.stubEnv("CRON_SECRET", "cron-secret");
  webpush.sendNotification.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
  authMock.getCurrentUser.mockResolvedValue(null);
});

describe("push preferences and subscriptions", () => {
  it("defaults to off with all categories on and persists updates", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);

    expect(await getPushPreferences(db, user.id)).toEqual({
      enabled: false,
      categories: { due_reminders: true, waitlist_available: true, new_arrivals: true },
    });

    await savePushPreferences(db, user.id, { enabled: true, categories: { due_reminders: false } });
    expect(await getPushPreferences(db, user.id)).toEqual({
      enabled: true,
      categories: { due_reminders: false, waitlist_available: true, new_arrivals: true },
    });

    await savePushPreferences(db, user.id, { categories: { waitlist_available: false } });
    expect(await getPushPreferences(db, user.id)).toEqual({
      enabled: true,
      categories: { due_reminders: false, waitlist_available: false, new_arrivals: true },
    });

    await savePushPreferences(db, user.id, { categories: { new_arrivals: false } });
    expect(await getPushPreferences(db, user.id)).toEqual({
      enabled: true,
      categories: { due_reminders: false, waitlist_available: false, new_arrivals: false },
    });
  });

  it("keeps multiple devices and prevents another user from claiming, changing or deleting them", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const alice = await makeUser(db);
    const bob = await makeUser(db);

    const first = await upsertPushSubscription(db, alice.id, { endpoint: endpoint("one"), keys: keys("one") });
    const second = await upsertPushSubscription(db, alice.id, { endpoint: endpoint("two"), keys: keys("two") });
    expect(first.ok && second.ok).toBe(true);

    const updated = await upsertPushSubscription(db, alice.id, {
      endpoint: endpoint("one"),
      keys: { ...keys("one"), p256dh: "updated-p256dh-value-123456" },
    });
    expect(updated).toEqual(first);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, alice.id))).toHaveLength(2);
    expect((await db.query.pushSubscriptions.findFirst({ where: eq(pushSubscriptions.endpoint, endpoint("one")) }))?.p256dh).toBe(
      "updated-p256dh-value-123456",
    );

    expect(await upsertPushSubscription(db, bob.id, { endpoint: endpoint("one"), keys: keys("bob") })).toEqual({
      ok: false,
      error: "owned",
    });
    expect(await deletePushSubscription(db, bob.id, endpoint("one"))).toBe(false);
    expect(await db.query.pushSubscriptions.findFirst({ where: eq(pushSubscriptions.endpoint, endpoint("one")) })).toBeDefined();

    expect(await deletePushSubscription(db, alice.id, endpoint("one"))).toBe(true);
    expect(await db.query.pushSubscriptions.findFirst({ where: eq(pushSubscriptions.endpoint, endpoint("one")) })).toBeUndefined();
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, alice.id))).toHaveLength(1);
  });

  it("accepts only HTTPS endpoints from known browser push services", () => {
    expect(isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isPushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc")).toBe(true);
    expect(isPushEndpoint("https://wns2-par02p.notify.windows.com/w/?token=abc")).toBe(true);
    expect(isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isPushEndpoint("https://localhost/push")).toBe(false);
    expect(isPushEndpoint("https://evil.example.com/push")).toBe(false);
    expect(isPushEndpoint("not-a-url")).toBe(false);
  });
});

describe("push subscription API route", () => {
  it("requires sign-in and validates input", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    dbMock.getDb.mockResolvedValue(db);
    const { POST, DELETE } = await import("@/app/api/push/subscriptions/route");

    const unauth = await POST(
      new Request("http://localhost/api/push/subscriptions", {
        method: "POST",
        body: JSON.stringify({ endpoint: endpoint("unauth"), keys: keys("unauth") }),
      }),
    );
    expect(unauth.status).toBe(401);
    expect(
      (
        await DELETE(
          new Request("http://localhost/api/push/subscriptions", {
            method: "DELETE",
            body: JSON.stringify({ endpoint: endpoint("unauth") }),
          }),
        )
      ).status,
    ).toBe(401);

    authMock.getCurrentUser.mockResolvedValue(currentUser(db, user));
    const bad = await POST(
      new Request("http://localhost/api/push/subscriptions", {
        method: "POST",
        body: JSON.stringify({ endpoint: "https://evil.example.com/push", keys: keys("bad") }),
      }),
    );
    expect(bad.status).toBe(400);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });

  it("registers, updates and deletes only the signed-in user's subscription", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const alice = await makeUser(db);
    const bob = await makeUser(db);
    dbMock.getDb.mockResolvedValue(db);
    const { POST, DELETE } = await import("@/app/api/push/subscriptions/route");
    const body = JSON.stringify({ endpoint: endpoint("shared"), keys: keys("shared") });

    authMock.getCurrentUser.mockResolvedValue(currentUser(db, alice));
    const created = await POST(new Request("http://localhost/api/push/subscriptions", { method: "POST", body }));
    expect(created.status).toBe(200);
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, alice.id))).toHaveLength(1);

    authMock.getCurrentUser.mockResolvedValue(currentUser(db, bob));
    const conflict = await POST(new Request("http://localhost/api/push/subscriptions", { method: "POST", body }));
    expect(conflict.status).toBe(409);
    const foreignDelete = await DELETE(
      new Request("http://localhost/api/push/subscriptions", {
        method: "DELETE",
        body: JSON.stringify({ endpoint: endpoint("shared") }),
      }),
    );
    expect(foreignDelete.status).toBe(200);
    expect(await foreignDelete.json()).toEqual({ ok: true, deleted: false });
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, alice.id))).toHaveLength(1);

    authMock.getCurrentUser.mockResolvedValue(currentUser(db, alice));
    const ownDelete = await DELETE(
      new Request("http://localhost/api/push/subscriptions", {
        method: "DELETE",
        body: JSON.stringify({ endpoint: endpoint("shared") }),
      }),
    );
    expect(ownDelete.status).toBe(200);
    expect(await ownDelete.json()).toEqual({ ok: true, deleted: true });
    expect(await db.select().from(pushSubscriptions)).toHaveLength(0);
  });
});

describe("daily push delivery", () => {
  it("delivers only to enabled users and enabled categories, to every device, with minimal payloads and no duplicates", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const [alice, bob, carol, dave] = await Promise.all([makeUser(db), makeUser(db), makeUser(db), makeUser(db)]);
    await addSub(db, alice.id, "alice-1");
    await addSub(db, alice.id, "alice-2");
    await addSub(db, bob.id, "bob-1");
    await addSub(db, carol.id, "carol-1");
    await addSub(db, dave.id, "dave-1");

    await savePushPreferences(db, alice.id, { enabled: true });
    await savePushPreferences(db, bob.id, { enabled: false });
    await savePushPreferences(db, carol.id, { enabled: true, categories: { due_reminders: false } });
    await savePushPreferences(db, dave.id, { enabled: true, categories: { waitlist_available: false } });

    const now = new Date();
    const sentAt = new Date(now.getTime() - 60_000);
    const dueForAlice = await addNotification(db, alice.id, "due_soon", "alice-due", sentAt, "Alice due soon");
    const holdForAlice = await addNotification(db, alice.id, "hold_ready", "alice-hold", sentAt, "Alice hold ready");
    await addNotification(db, alice.id, "fine", "alice-fine", sentAt, "Alice fine");
    await addNotification(db, bob.id, "overdue", "bob-overdue", sentAt, "Bob overdue");
    await addNotification(db, carol.id, "overdue", "carol-overdue", sentAt, "Carol overdue");
    await addNotification(db, dave.id, "hold_ready", "dave-hold", sentAt, "Dave hold ready");
    await addNotification(db, alice.id, "overdue", "alice-old", new Date(now.getTime() - 30 * 60 * 60 * 1000), "Alice old");

    const first = await deliverPendingPush(db, { now });
    expect(first).toEqual({ sent: 4, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(4);

    const calledEndpoints = webpush.sendNotification.mock.calls.map((c) => c[0].endpoint).sort();
    expect(calledEndpoints).toEqual([endpoint("alice-1"), endpoint("alice-1"), endpoint("alice-2"), endpoint("alice-2")].sort());

    for (const call of webpush.sendNotification.mock.calls) {
      const payload = JSON.parse(call[1] as string);
      expect(Object.keys(payload).sort()).toEqual(["body", "href", "notificationId", "title"]);
      expect([dueForAlice.id, holdForAlice.id]).toContain(payload.notificationId);
      expect(payload.href).toBe("/loans?view=mine");
      expect(JSON.stringify(payload)).not.toContain(alice.email);
    }
    expect(await db.select().from(pushDeliveries)).toHaveLength(4);

    const second = await deliverPendingPush(db, { now });
    expect(second).toEqual({ sent: 0, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(4);
  });

  it("removes expired subscriptions, isolates failures and allows retrying failed deliveries", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const [alice, bob] = await Promise.all([makeUser(db), makeUser(db)]);
    await addSub(db, alice.id, "ok");
    await addSub(db, alice.id, "gone");
    await addSub(db, bob.id, "flaky");
    await savePushPreferences(db, alice.id, { enabled: true });
    await savePushPreferences(db, bob.id, { enabled: true });

    const now = new Date();
    const createdAt = new Date(now.getTime() - 60_000);
    await addNotification(db, alice.id, "due_soon", "alice-due", createdAt, "Alice due");
    await addNotification(db, bob.id, "overdue", "bob-overdue", createdAt, "Bob overdue");

    webpush.sendNotification.mockImplementation(async (sub: { endpoint: string }) => {
      if (sub.endpoint === endpoint("gone")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      if (sub.endpoint === endpoint("flaky")) throw Object.assign(new Error("Server error"), { statusCode: 500 });
      return { statusCode: 201, body: "", headers: {} };
    });

    const first = await deliverPendingPush(db, { now });
    expect(first).toEqual({ sent: 1, failed: 1, removed: 1 });
    expect(await db.query.pushSubscriptions.findFirst({ where: eq(pushSubscriptions.endpoint, endpoint("gone")) })).toBeUndefined();
    expect(await db.query.pushSubscriptions.findFirst({ where: eq(pushSubscriptions.endpoint, endpoint("flaky")) })).toBeDefined();
    expect(await db.select().from(pushDeliveries)).toHaveLength(1);
    expect((await db.query.pushDeliveries.findFirst())?.subscriptionId).toBeDefined();

    webpush.sendNotification.mockReset();
    webpush.sendNotification.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
    const second = await deliverPendingPush(db, { now });
    expect(second).toEqual({ sent: 1, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(webpush.sendNotification.mock.calls[0][0].endpoint).toBe(endpoint("flaky"));
    expect(await db.select().from(pushDeliveries)).toHaveLength(2);
  });

  it("skips delivery cleanly when VAPID keys are not configured", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "user");
    await savePushPreferences(db, user.id, { enabled: true });
    await addNotification(db, user.id, "due_soon", "user-due", new Date(Date.now() - 60_000));
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "");

    expect(await deliverPendingPush(db)).toEqual({ sent: 0, failed: 0, removed: 0, skipped: true });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
    expect(await db.select().from(notificationPreferences)).toHaveLength(1);
  });
});

describe("push cron route and key endpoint", () => {
  it("rejects missing or wrong secrets and delivers once on authenticated calls", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const user = await makeUser(db);
    await addSub(db, user.id, "cron");
    await savePushPreferences(db, user.id, { enabled: true });
    await addNotification(db, user.id, "hold_ready", "cron-hold", new Date(Date.now() - 60_000), "Book available");
    dbMock.getDb.mockResolvedValue(db);
    const { GET } = await import("@/app/api/cron/push/route");

    expect((await GET(new Request("http://localhost/api/cron/push"))).status).toBe(401);
    expect(
      (
        await GET(
          new Request("http://localhost/api/cron/push", { headers: { authorization: "Bearer wrong" } }),
        )
      ).status,
    ).toBe(401);

    const request = new Request("http://localhost/api/cron/push", {
      headers: { authorization: "Bearer cron-secret" },
    });
    const response = await GET(request);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, push: { sent: 1, failed: 0, removed: 0 } });

    const rerun = await GET(request);
    expect(await rerun.json()).toEqual({ ok: true, push: { sent: 0, failed: 0, removed: 0 } });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });

  it("exposes only the public VAPID key", async () => {
    const { GET } = await import("@/app/api/push/key/route");
    const response = await GET();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ publicKey: "test-public-key" });

    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "");
    const missing = await GET();
    expect(missing.status).toBe(503);
  });
});

describe("push preference storage is per user", () => {
  it("does not let one user's preferences affect another", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const [alice, bob] = await Promise.all([makeUser(db), makeUser(db)]);
    await savePushPreferences(db, alice.id, { enabled: true, categories: { due_reminders: false } });
    await savePushPreferences(db, bob.id, { enabled: false });
    const a = await db.select().from(notificationPreferences).where(and(eq(notificationPreferences.userId, alice.id)));
    const b = await db.select().from(notificationPreferences).where(and(eq(notificationPreferences.userId, bob.id)));
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(await getPushPreferences(db, bob.id)).toEqual({
      enabled: false,
      categories: { due_reminders: true, waitlist_available: true, new_arrivals: true },
    });
  });
});

describe("manual test push", () => {
  it("sends a test notification to the admin's registered browsers without exposing secrets", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    await addSub(db, admin.id, "admin-1");
    await addSub(db, admin.id, "admin-2");

    const result = await sendTestPush(db, admin.id);
    expect(result).toEqual({ sent: 2, failed: 0, removed: 0 });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(2);
    for (const call of webpush.sendNotification.mock.calls) {
      const payload = JSON.parse(call[1] as string);
      expect(Object.keys(payload).sort()).toEqual(["body", "href", "notificationId", "title"]);
      expect(payload.href).toBe("/account");
      expect(payload.notificationId).toMatch(/^test-/);
      expect(JSON.stringify(payload)).not.toContain("test-private-key");
      expect(JSON.stringify(payload)).not.toContain("admin-1");
    }
    expect(callOptions()).toEqual({ vapidDetails: { subject: "mailto:test@example.com", publicKey: "test-public-key", privateKey: "test-private-key" }, TTL: 86400, urgency: "normal" });
  });

  it("reports when the user has no subscribed browser", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");

    expect(await sendTestPush(db, admin.id)).toEqual({ sent: 0, failed: 0, removed: 0, noSubscriptions: true });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  it("removes expired subscriptions and reports failures", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    await addSub(db, admin.id, "gone");

    webpush.sendNotification.mockRejectedValueOnce(Object.assign(new Error("Gone"), { statusCode: 410 }));
    expect(await sendTestPush(db, admin.id)).toEqual({ sent: 0, failed: 0, removed: 1 });
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, admin.id))).toHaveLength(0);

    await addSub(db, admin.id, "flaky");
    webpush.sendNotification.mockRejectedValueOnce(Object.assign(new Error("Server error"), { statusCode: 500 }));
    expect(await sendTestPush(db, admin.id)).toEqual({ sent: 0, failed: 1, removed: 0 });
    expect(await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, admin.id))).toHaveLength(1);
  });

  it("skips cleanly when VAPID configuration is missing or invalid", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    const admin = await makeUser(db, "admin");
    await addSub(db, admin.id, "admin");

    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    expect(await sendTestPush(db, admin.id)).toEqual({ sent: 0, failed: 0, removed: 0, skipped: true });
    vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "");
    expect(await sendTestPush(db, admin.id)).toEqual({ sent: 0, failed: 0, removed: 0, skipped: true });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });
});

function callOptions() {
  return (webpush.sendNotification.mock.calls[0] as unknown[])[2];
}
