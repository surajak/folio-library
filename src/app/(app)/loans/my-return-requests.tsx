"use client";

import { useTransition } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { withdrawReturnRequestAction } from "@/lib/actions/return-requests";
import type { ReturnRequestView } from "@/lib/return-requests";
import { useI18n } from "@/i18n/client";

const statusKey = {
  pending: "loansPage.returnRequestPending",
  confirmed: "loansPage.returnRequestConfirmed",
  withdrawn: "loansPage.returnRequestWithdrawn",
  expired: "loansPage.returnRequestExpired",
} as const;

/** The member's own return requests; pending rows show a countdown and withdraw control. */
export function MyReturnRequests({ requests, now }: { requests: ReturnRequestView[]; now: number }) {
  const [pending, start] = useTransition();
  const { t, relative } = useI18n();
  if (!requests.length) return null;

  const withdraw = (id: string) =>
    start(async () => {
      const res = await withdrawReturnRequestAction(id);
      if (res.ok) toast.success(res.message);
      else toast.error(res.error);
    });

  return (
    <div className="space-y-2">
      <h2 className="text-sm font-semibold">{t("loansPage.myReturnRequests")}</h2>
      <ul className="space-y-2">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
            <span className="font-medium">{r.title}</span>
            <Badge variant="outline">{t(statusKey[r.status])}</Badge>
            {r.status === "pending" && (
              <span className="text-muted-foreground">{t("loansPage.returnExpiresIn", { when: relative(new Date(r.expiresAt), now) })}</span>
            )}
            {r.status === "pending" && (
              <Button size="sm" variant="outline" className="ml-auto" disabled={pending} onClick={() => withdraw(r.id)}>
                {pending && <Loader2 className="animate-spin" />} {t("bookActions.withdrawReturn")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
