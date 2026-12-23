"use client";

import { useState, useTransition } from "react";
import { Loader2, MailPlus, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { createInvitationAction, revokeInvitationAction } from "@/lib/actions/invitations";
import type { ActionResult } from "@/lib/actions/result";
import { useI18n } from "@/i18n/client";

function useRun() {
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<ActionResult<unknown>>, after?: () => void, fallbackSuccess?: string) =>
    start(async () => {
      const res = await fn();
      if (res.ok) {
        toast.success(res.message ?? fallbackSuccess);
        after?.();
      } else toast.error(res.error);
    });
  return { pending, run };
}

export function CreateInvitationForm() {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"member" | "librarian" | "admin">("member");
  const { pending, run } = useRun();
  const { t } = useI18n();

  return (
    <form
      className="grid gap-4 rounded-xl border bg-card p-4 md:grid-cols-[minmax(0,1fr)_180px_auto] md:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createInvitationAction({ email, role }), () => {
          setEmail("");
          setRole("member");
        }, t("invitations.created"));
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="invite-email">{t("invitations.email")}</Label>
        <Input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div className="grid gap-1.5">
        <Label>{t("invitations.role")}</Label>
        <Select value={role} onValueChange={(v) => setRole(v as typeof role)}>
          <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="member">{t("roles.member")}</SelectItem>
            <SelectItem value="librarian">{t("roles.librarian")}</SelectItem>
            <SelectItem value="admin">{t("roles.admin")}</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Button type="submit" disabled={pending || !email.trim()}>
        {pending ? <Loader2 className="animate-spin" /> : <MailPlus />} {t("invitations.create")}
      </Button>
    </form>
  );
}

export function RevokeInvitationButton({ invitationId }: { invitationId: string }) {
  const { pending, run } = useRun();
  const { t } = useI18n();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() => run(() => revokeInvitationAction(invitationId), undefined, t("invitations.revoked"))}
    >
      {pending ? <Loader2 className="animate-spin" /> : <XCircle />} {t("invitations.revoke")}
    </Button>
  );
}
