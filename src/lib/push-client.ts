// Browser-only helpers for the PWA service worker and Web Push subscription.

export type PushSetupFailure = "unsupported" | "unconfigured" | "denied" | "dismissed" | "failed";

export type PushBrowserState = {
  supported: boolean;
  permission: NotificationPermission | "unsupported";
  subscribed: boolean;
};

export function pushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

async function pushRegistration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

export async function getPushBrowserState(): Promise<PushBrowserState> {
  if (!pushSupported()) return { supported: false, permission: "unsupported", subscribed: false };
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const subscription = await reg?.pushManager.getSubscription();
    return { supported: true, permission: Notification.permission, subscribed: Boolean(subscription) };
  } catch {
    return { supported: true, permission: Notification.permission, subscribed: false };
  }
}

/**
 * Subscribes this browser and registers the endpoint with the server. Notification permission
 * is requested here, which must only be called from an explicit user action.
 */
export async function ensurePushSubscription(
  publicKey: string,
): Promise<{ ok: true; endpoint: string } | { ok: false; reason: PushSetupFailure }> {
  if (!pushSupported()) return { ok: false, reason: "unsupported" };
  if (!publicKey) return { ok: false, reason: "unconfigured" };

  let permission = Notification.permission;
  if (permission === "default") permission = await Notification.requestPermission();
  if (permission !== "granted") return { ok: false, reason: permission === "denied" ? "denied" : "dismissed" };

  try {
    const reg = await pushRegistration();
    let subscription = await reg.pushManager.getSubscription();
    if (!subscription) {
      subscription = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    }
    const json = subscription.toJSON();
    const p256dh = json.keys?.p256dh;
    const auth = json.keys?.auth;
    if (!p256dh || !auth) return { ok: false, reason: "failed" };

    const res = await fetch("/api/push/subscriptions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: subscription.endpoint, keys: { p256dh, auth } }),
    });
    if (!res.ok) return { ok: false, reason: "failed" };
    return { ok: true, endpoint: subscription.endpoint };
  } catch (err) {
    console.error("[push] subscription failed", err);
    return { ok: false, reason: "failed" };
  }
}

/** Removes this browser's subscription locally and (best effort) from the signed-in account. */
export async function removePushSubscription(): Promise<void> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const subscription = await reg?.pushManager.getSubscription();
    if (!subscription) return;
    const endpoint = subscription.endpoint;
    await fetch("/api/push/subscriptions", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    }).catch(() => {});
    await subscription.unsubscribe();
  } catch (err) {
    console.warn("[push] cleanup failed", err);
  }
}
