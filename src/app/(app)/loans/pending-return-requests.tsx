"use client";

import { useTransition } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { confirmReturnRequestAction, withdrawReturnRequestAction } from "@/lib/actions/return-requests";
import type { ReturnRequestView } from "@/lib/return-requests";
import { useI18n } from "@/i18n/client";

/** Staff desk queue of live return requests: confirm or withdraw one. */
export function PendingReturnRequests({ requests, now }: { requests: ReturnRequestView[]; now: number }) {
  const [pending, start] = useTransition();
  const { t, relative } = useI18n();
  if (!requests.length) return null;

  const act = (fn: () => Promise<{ ok: boolean; error?: string; message?: string }>) =>
    start(async () => {
      const res = await fn();
      if (res.ok) toast.success(res.message);
      else toast.error(res.error);
    });

  return (
    <div className="space-y-2">
      <h2 className="text-sm font-semibold">{t("loansPage.pendingReturns")}</h2>
      <ul className="space-y-2">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
            <span className="font-medium">{r.title}</span>
            <span className="text-muted-foreground">{r.memberName}</span>
            <span className="font-mono text-xs text-muted-foreground">{r.barcode}</span>
            <span className="text-muted-foreground">{t("loansPage.returnExpiresIn", { when: relative(new Date(r.expiresAt), now) })}</span>
            <span className="ml-auto flex gap-2">
              <Button size="sm" disabled={pending} onClick={() => act(() => confirmReturnRequestAction(r.id))}>
                {pending && <Loader2 className="animate-spin" />} {t("loansPage.confirmReturn")}
              </Button>
              <Button size="sm" variant="outline" disabled={pending} onClick={() => act(() => withdrawReturnRequestAction(r.id))}>
                {t("loansPage.withdrawRequest")}
              </Button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
