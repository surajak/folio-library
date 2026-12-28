import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { books, newArrivals } from "@/lib/db/schema";
import { getPushPreferences, upsertPushSubscription } from "@/lib/push";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";

const webpush = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock("web-push", () => ({ sendNotification: webpush.sendNotification }));

const dbMock = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: dbMock.getDb }));

vi.mock("@/i18n/server", () => ({ getI18n: async () => ({ t: (key: string) => key, tk: (key: string) => key }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/auth", () => ({ auth: vi.fn() }));

let db: DB;

const signInAs = async (userId: string | null) => {
  const { auth } = await import("@/auth");
  vi.mocked(auth).mockResolvedValue(userId ? ({ user: { id: userId } } as never) : (null as never));
};

async function addSub(userId: string, id: string) {
  const saved = await upsertPushSubscription(db, userId, {
    endpoint: `https://fcm.googleapis.com/fcm/send/${id}`,
    keys: { p256dh: `p256dh-key-${id}-abcdef`, auth: `auth-${id}-abcdef` },
  });
  if (!saved.ok) throw new Error("subscription was not saved");
}

beforeEach(async () => {
  vi.clearAllMocks();
  db = await createTestDb();
  await makeLibrary(db);
  vi.mocked(dbMock.getDb).mockResolvedValue(db);
  vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "test-public-key");
  vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
  vi.stubEnv("VAPID_SUBJECT", "mailto:test@example.com");
  webpush.sendNotification.mockResolvedValue({ statusCode: 201, body: "", headers: {} });
});

describe("manual test push server action", () => {
  it("allows an admin to notify only their own subscribed browsers", async () => {
    const admin = await makeUser(db, "admin");
    const other = await makeUser(db, "admin");
    await addSub(admin.id, "admin-browser");
    await addSub(other.id, "other-browser");
    await signInAs(admin.id);

    const { sendTestPushToMe } = await import("@/lib/actions/push");
    const res = await sendTestPushToMe();
    expect(res).toEqual({
      ok: true,
      message: "actions.pushTestSent",
      data: { sent: 1, failed: 0, removed: 0 },
    });
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
    expect(webpush.sendNotification.mock.calls[0][0].endpoint).toBe("https://fcm.googleapis.com/fcm/send/admin-browser");
    const payload = JSON.parse(webpush.sendNotification.mock.calls[0][1] as string);
    expect(payload.href).toBe("/account");
    expect(JSON.stringify(payload)).not.toContain("test-private-key");
  });

  it("denies members and signed-out users", async () => {
    const member = await makeUser(db, "member");
    await addSub(member.id, "member-browser");
    const { sendTestPushToMe } = await import("@/lib/actions/push");

    await signInAs(member.id);
    expect(await sendTestPushToMe()).toEqual({ ok: false, error: "errors.noPermission" });
    await signInAs(null);
    expect(await sendTestPushToMe()).toEqual({ ok: false, error: "errors.signInFirst" });
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  it("returns meaningful errors for missing subscription, missing config, expired and failed delivery", async () => {
    const admin = await makeUser(db, "admin");
    await signInAs(admin.id);
    const { sendTestPushToMe } = await import("@/lib/actions/push");

    expect(await sendTestPushToMe()).toEqual({ ok: false, error: "push.testNoSubscription" });

    await addSub(admin.id, "admin-browser");
    vi.stubEnv("VAPID_PRIVATE_KEY", "");
    expect(await sendTestPushToMe()).toEqual({ ok: false, error: "push.notConfiguredBody" });
    vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");

    webpush.sendNotification.mockRejectedValueOnce(Object.assign(new Error("Gone"), { statusCode: 410 }));
    expect(await sendTestPushToMe()).toEqual({ ok: false, error: "push.testExpired" });

    await addSub(admin.id, "admin-browser-2");
    await addSub(admin.id, "admin-browser-3");
    webpush.sendNotification
      .mockRejectedValueOnce(Object.assign(new Error("Server error"), { statusCode: 500 }))
      .mockResolvedValueOnce({ statusCode: 201, body: "", headers: {} });
    expect(await sendTestPushToMe()).toEqual({
      ok: true,
      message: "actions.pushTestSentPartial",
      data: { sent: 1, failed: 1, removed: 0 },
    });
  });

  it("saves the separate New Arrivals preference with the existing categories", async () => {
    const admin = await makeUser(db, "admin");
    await signInAs(admin.id);
    const { updatePushPreferences } = await import("@/lib/actions/push");
    const res = await updatePushPreferences({
      enabled: true,
      categories: { due_reminders: true, waitlist_available: false, new_arrivals: false },
    });
    expect(res).toEqual({ ok: true, message: "actions.pushSaved" });
    expect(await getPushPreferences(db, admin.id)).toEqual({
      enabled: true,
      categories: { due_reminders: true, waitlist_available: false, new_arrivals: false },
    });
  });
});

describe("new arrival recording in book actions", () => {
  it("records a new-arrival event when adding a book and when importing a CSV", async () => {
    const librarian = await makeUser(db, "librarian");
    await signInAs(librarian.id);
    const { createBook, importBooksCsv } = await import("@/lib/actions/books");

    const created = await createBook({ title: "Created Arrival", author: "Test Author", copies: 1 });
    expect(created.ok).toBe(true);
    const imported = await importBooksCsv("title,author,copies\nCSV One,Author,1\nCSV Two,Author,2\n");
    expect(imported.ok).toBe(true);

    const rows = await db
      .select({ title: books.title })
      .from(newArrivals)
      .innerJoin(books, eq(books.id, newArrivals.bookId));
    expect(rows.map((r) => r.title).sort()).toEqual(["CSV One", "CSV Two", "Created Arrival"]);
  });
});
