"use client";

import { useTransition } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { withdrawBorrowRequestAction } from "@/lib/actions/borrow-requests";
import type { RequestView } from "@/lib/borrow-requests";
import { useI18n } from "@/i18n/client";

const statusKey = {
  pending: "loansPage.requestPending",
  fulfilled: "loansPage.requestFulfilled",
  withdrawn: "loansPage.requestWithdrawn",
  expired: "loansPage.requestExpired",
} as const;

/** The member's own borrowing requests, with a withdraw control while one is pending. */
export function MyRequests({ requests, now }: { requests: RequestView[]; now: number }) {
  const [pending, start] = useTransition();
  const { t, relative } = useI18n();
  if (!requests.length) return null;

  const withdraw = (id: string) =>
    start(async () => {
      const res = await withdrawBorrowRequestAction(id);
      if (res.ok) toast.success(res.message);
      else toast.error(res.error);
    });

  return (
    <div className="space-y-2">
      <h2 className="text-sm font-semibold">{t("loansPage.myRequests")}</h2>
      <ul className="space-y-2">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
            <span className="font-medium">{r.title}</span>
            <Badge variant="outline">{t(statusKey[r.status])}</Badge>
            <span className="text-muted-foreground">{t("loansPage.requestedDays", { count: r.requestedDays })}</span>
            {r.status === "pending" && (
              <span className="text-muted-foreground">{t("loansPage.expiresIn", { when: relative(new Date(r.expiresAt), now) })}</span>
            )}
            {r.status === "pending" && (
              <Button size="sm" variant="outline" className="ml-auto" disabled={pending} onClick={() => withdraw(r.id)}>
                {pending && <Loader2 className="animate-spin" />} {t("loansPage.withdrawRequest")}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
