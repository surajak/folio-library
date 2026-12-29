"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, BellRing, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  ensurePushSubscription,
  getPushBrowserState,
  removePushSubscription,
  type PushBrowserState,
  type PushSetupFailure,
} from "@/lib/push-client";
import { updatePushPreferences, sendTestPushToMe } from "@/lib/actions/push";
import type { PushPreferences } from "@/lib/push";
import type { Translator } from "@/i18n";
import { useI18n } from "@/i18n/client";
import { cn } from "@/lib/utils";

function failureMessage(t: Translator["t"], reason: PushSetupFailure): string {
  switch (reason) {
    case "denied":
      return t("push.permissionDenied");
    case "dismissed":
      return t("push.permissionDismissed");
    case "unsupported":
      return t("push.unsupportedBody");
    case "unconfigured":
      return t("push.notConfiguredBody");
    default:
      return t("push.failed");
  }
}

function Notice({
  tone,
  title,
  children,
}: {
  tone: "danger" | "muted";
  title?: string;
  children: React.ReactNode;
}) {
  const Icon = tone === "danger" ? AlertTriangle : Info;
  return (
    <div
      className={cn(
        "flex gap-2.5 rounded-lg border px-3 py-2.5 text-sm",
        tone === "danger" ? "border-destructive/30 bg-destructive/8" : "border-border bg-muted/40 text-muted-foreground",
      )}
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", tone === "danger" && "text-destructive")} />
      <div className="space-y-0.5">
        {title && <p className="font-medium text-foreground">{title}</p>}
        <div>{children}</div>
      </div>
    </div>
  );
}

type PendingAction = "master" | "enable" | keyof PushPreferences["categories"];

function ToggleRow({
  id,
  title,
  description,
  checked,
  onCheckedChange,
  disabled,
  pending = false,
}: {
  id: string;
  title: string;
  description: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  pending?: boolean;
}) {
  return (
    <div
      className="flex items-start justify-between gap-4 rounded-lg border p-3.5"
      aria-busy={pending}
    >
      <div className="space-y-0.5">
        <label htmlFor={id} className="cursor-pointer text-sm font-medium">
          {title}
        </label>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="flex size-3.5 items-center justify-center" aria-hidden="true">
          {pending && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
        </span>
        <Switch
          id={id}
          checked={checked}
          onCheckedChange={onCheckedChange}
          disabled={disabled || pending}
        />
      </div>
    </div>
  );
}

export function NotificationSettings({
  initial,
  publicKey,
  configured,
  isAdmin = false,
}: {
  initial: PushPreferences;
  publicKey: string;
  configured: boolean;
  isAdmin?: boolean;
}) {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [categories, setCategories] = useState(initial.categories);
  const [browser, setBrowser] = useState<PushBrowserState | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [testing, setTesting] = useState(false);
  const busy = pending !== null;

  const refreshBrowser = async () => setBrowser(await getPushBrowserState());

  useEffect(() => {
    let active = true;
    void getPushBrowserState().then((state) => {
      if (active) setBrowser(state);
    });
    return () => {
      active = false;
    };
  }, []);

  const subscribeAndSave = async (action: "master" | "enable") => {
    if (busy) return;
    setPending(action);
    try {
      const result = await ensurePushSubscription(publicKey);
      if (!result.ok) {
        toast.error(failureMessage(t, result.reason));
        await refreshBrowser();
        return;
      }
      const res = await updatePushPreferences({ enabled: true, categories });
      if (!res.ok) {
        toast.error(res.error);
        await removePushSubscription();
        await refreshBrowser();
        return;
      }
      setEnabled(true);
      toast.success(res.message);
      await refreshBrowser();
    } finally {
      setPending(null);
    }
  };

  const disable = async () => {
    if (busy) return;
    setPending("master");
    try {
      const res = await updatePushPreferences({ enabled: false, categories });
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      setEnabled(false);
      await removePushSubscription();
      await refreshBrowser();
      toast.success(res.message);
    } finally {
      setPending(null);
    }
  };

  const toggleMaster = (next: boolean) => {
    if (next) void subscribeAndSave("master");
    else void disable();
  };

  const toggleCategory = async (key: keyof PushPreferences["categories"], next: boolean) => {
    if (busy) return;
    const updated = { ...categories, [key]: next };
    setPending(key);
    try {
      const res = await updatePushPreferences({ enabled, categories: updated });
      if (res.ok) {
        setCategories(updated);
        toast.success(res.message);
      } else toast.error(res.error);
    } finally {
      setPending(null);
    }
  };

  const sendTest = async () => {
    if (testing) return;
    setTesting(true);
    try {
      const res = await sendTestPushToMe();
      if (res.ok) {
        if (res.message) toast.success(res.message);
      } else toast.error(res.error);
    } finally {
      setTesting(false);
    }
  };

  const permission = browser?.permission ?? "default";
  const statusKey =
    !configured
      ? "statusNotConfigured"
      : !browser?.supported
        ? browser === null
          ? "statusDefault"
          : "statusUnsupported"
        : permission === "denied"
          ? "statusDenied"
          : permission === "granted"
            ? "statusGranted"
            : "statusDefault";
  const statusText = t(`push.${statusKey}`);
  const masterDisabled = busy || (!enabled && (!configured || !browser?.supported));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellRing className="size-5 text-primary" /> {t("push.title")}
        </CardTitle>
        <CardDescription>{t("push.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {browser && !configured && <Notice tone="muted">{t("push.notConfiguredBody")}</Notice>}
        {browser && configured && !browser.supported && <Notice tone="muted">{t("push.unsupportedBody")}</Notice>}
        {browser && configured && browser.supported && permission === "denied" && (
          <Notice tone="danger" title={t("push.deniedTitle")}>
            {t("push.deniedBody")}
          </Notice>
        )}

        <ToggleRow
          id="push-master"
          title={t("push.master")}
          description={t("push.masterHint")}
          checked={enabled}
          onCheckedChange={toggleMaster}
          disabled={masterDisabled}
          pending={pending === "master"}
        />

        {enabled && browser?.supported && configured && permission !== "denied" && !browser.subscribed && (
          <Notice tone="muted">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{t("push.thisBrowserOff")}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void subscribeAndSave("enable")}
                disabled={busy}
              >
                {pending === "enable" ? <Loader2 className="animate-spin" /> : null} {t("push.enableThisBrowser")}
              </Button>
            </div>
          </Notice>
        )}

        <div className="grid gap-3">
          <ToggleRow
            id="push-due-reminders"
            title={t("push.dueReminders")}
            description={t("push.dueRemindersHint")}
            checked={categories.due_reminders}
            onCheckedChange={(next) => void toggleCategory("due_reminders", next)}
            disabled={busy}
            pending={pending === "due_reminders"}
          />
          <ToggleRow
            id="push-waitlist-available"
            title={t("push.waitlistAvailable")}
            description={t("push.waitlistAvailableHint")}
            checked={categories.waitlist_available}
            onCheckedChange={(next) => void toggleCategory("waitlist_available", next)}
            disabled={busy}
            pending={pending === "waitlist_available"}
          />
          <ToggleRow
            id="push-new-arrivals"
            title={t("push.newArrivals")}
            description={t("push.newArrivalsHint")}
            checked={categories.new_arrivals}
            onCheckedChange={(next) => void toggleCategory("new_arrivals", next)}
            disabled={busy}
            pending={pending === "new_arrivals"}
          />
        </div>

        {isAdmin && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed p-3.5">
            <div className="space-y-0.5">
              <p className="text-sm font-medium">{t("push.testTitle")}</p>
              <p className="text-xs text-muted-foreground">{t("push.testHint")}</p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void sendTest()}
              disabled={testing || busy || !configured}
            >
              {testing ? <Loader2 className="animate-spin" /> : <BellRing className="size-4" />} {t("push.testButton")}
            </Button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <p>{t("push.dailyNote")}</p>
          <p className="flex items-center gap-1.5">
            <span
              className={cn(
                "size-1.5 rounded-full",
                statusKey === "statusGranted" ? "bg-success" : statusKey === "statusDenied" ? "bg-destructive" : "bg-muted-foreground/50",
              )}
            />
            {t("push.statusLabel", { status: statusText })}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
