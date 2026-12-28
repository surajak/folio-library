import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const ORIGIN = "https://folio.test";
const FALLBACK = `${ORIGIN}/dashboard`;
const source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");

type WorkerEvent = {
  data?: { json(): unknown; text(): string } | null;
  notification?: { close(): void; data?: { url?: unknown } };
  waitUntil(promise: Promise<unknown>): void;
};
type Listener = (event: WorkerEvent) => void;

function createWorker() {
  const listeners: Record<string, Listener> = {};
  const notifications: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: ORIGIN },
    addEventListener(type: string, listener: Listener) {
      listeners[type] = listener;
    },
    skipWaiting() {},
    clients: {
      claim: async () => {},
      matchAll: async () => [],
      openWindow: async (url: string) => {
        opened.push(url);
        return null;
      },
    },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => {
        notifications.push({ title, options });
      },
    },
  };
  runInNewContext(source, { self, URL, Uint8Array, atob });
  return { listeners, notifications, opened };
}

function listenerFor(listeners: Record<string, Listener>, type: string): Listener {
  const listener = listeners[type];
  if (!listener) throw new Error(`Missing ${type} listener`);
  return listener;
}

async function dispatchPush(href: unknown) {
  const worker = createWorker();
  let pending: Promise<unknown> | undefined;
  listenerFor(worker.listeners, "push")({
    data: { json: () => ({ title: "Book reminder", body: "Return your book.", href, notificationId: "n1" }), text: () => "" },
    waitUntil(promise) {
      pending = promise;
    },
  });
  await pending;
  return worker.notifications[0]?.options.data as { url: string; notificationId?: string };
}

async function dispatchClick(url: unknown) {
  const worker = createWorker();
  let pending: Promise<unknown> | undefined;
  let closed = false;
  listenerFor(worker.listeners, "notificationclick")({
    notification: {
      close: () => {
        closed = true;
      },
      data: { url },
    },
    waitUntil(promise) {
      pending = promise;
    },
  });
  await pending;
  expect(closed).toBe(true);
  return worker.opened[0];
}

const cases: { name: string; input: unknown; expected: string }[] = [
  { name: "a normal internal path", input: "/books/123", expected: `${ORIGIN}/books/123` },
  { name: "a query string", input: "/loans?view=mine&filter=overdue", expected: `${ORIGIN}/loans?view=mine&filter=overdue` },
  { name: "a same-origin absolute URL", input: `${ORIGIN}/books/123?tab=hold`, expected: `${ORIGIN}/books/123?tab=hold` },
  { name: "a protocol-relative external URL", input: "//evil.example/phish", expected: FALLBACK },
  { name: "a backslash-based external URL bypass", input: "/\\evil.example/phish", expected: FALLBACK },
  { name: "an absolute external URL", input: "https://evil.example/phish", expected: FALLBACK },
  { name: "a javascript URL", input: "javascript:alert(1)", expected: FALLBACK },
  { name: "an invalid URL", input: "http://[::1", expected: FALLBACK },
  { name: "an empty URL", input: "   ", expected: FALLBACK },
  { name: "a missing URL", input: undefined, expected: FALLBACK },
];

describe("service worker notification URLs", () => {
  it("displays a push notification with title, body, icon, badge, tag and data", async () => {
    const worker = createWorker();
    let pending: Promise<unknown> | undefined;
    listenerFor(worker.listeners, "push")({
      data: { json: () => ({ title: "Book reminder", body: "Return your book.", href: "/books/123", notificationId: "n1" }), text: () => "" },
      waitUntil(promise) {
        pending = promise;
      },
    });
    await pending;
    expect(worker.notifications[0]).toEqual({
      title: "Book reminder",
      options: {
        body: "Return your book.",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
        tag: "n1",
        data: { url: `${ORIGIN}/books/123`, notificationId: "n1" },
      },
    });
  });

  it.each(cases)("uses the same-origin URL for push notification $name", async ({ input, expected }) => {
    const data = await dispatchPush(input);
    expect(data.url).toBe(expected);
    expect(data.notificationId).toBe("n1");
  });

  it.each(cases)("opens the same-origin URL on notification click for $name", async ({ input, expected }) => {
    expect(await dispatchClick(input)).toBe(expected);
  });
});
