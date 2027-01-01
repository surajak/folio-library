"use client";

import { useEffect, useState, useTransition, type FormEvent } from "react";
import { AlertCircle, Loader2, MailPlus, Plus, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { createInvitationAction, revokeInvitationAction } from "@/lib/actions/invitations";
import type { ActionResult } from "@/lib/actions/result";
import type { Role } from "@/lib/db/schema";
import { useI18n } from "@/i18n/client";
import { cn } from "@/lib/utils";

const ROLES: Role[] = ["member", "librarian", "admin"];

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

export function RevokeInvitationButton({ invitationId, className }: { invitationId: string; className?: string }) {
  const { pending, run } = useRun();
  const { t } = useI18n();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending}
      className={cn(className)}
      onClick={() => run(() => revokeInvitationAction(invitationId), undefined, t("invitations.revoked"))}
    >
      {pending ? <Loader2 className="animate-spin" /> : <XCircle />} {t("invitations.revoke")}
    </Button>
  );
}

/** Mobile-only floating invite button and its bottom-sheet form. Hidden from md upwards. */
export function MobileInvite() {
  const [open, setOpen] = useState(false);
  const { t } = useI18n();

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)");
    const onChange = (event: MediaQueryListEvent) => {
      if (event.matches) setOpen(false);
    };
    desktop.addEventListener("change", onChange);
    return () => desktop.removeEventListener("change", onChange);
  }, []);

  return (
    <>
      <Button
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-40 h-12 gap-2 rounded-full px-5 text-sm shadow-lift md:hidden"
      >
        <Plus className="size-4" aria-hidden /> {t("invitations.invite")}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          className="max-h-[90dvh] gap-0 overflow-y-auto rounded-t-2xl pb-[max(1.25rem,env(safe-area-inset-bottom))] md:hidden"
        >
          <SheetHeader className="flex-row items-start justify-between gap-3 px-5 pt-5 pb-1">
            <div className="min-w-0 space-y-1">
              <SheetTitle>{t("invitations.create")}</SheetTitle>
              <SheetDescription>{t("invitations.sheetHint")}</SheetDescription>
            </div>
            <SheetClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="-mt-2 -mr-2 size-11 shrink-0 rounded-full text-muted-foreground"
                aria-label={t("common.close")}
              >
                <X />
              </Button>
            </SheetClose>
          </SheetHeader>
          <CreateInvitationSheetForm onCreated={() => setOpen(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}

function CreateInvitationSheetForm({ onCreated }: { onCreated: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const { t } = useI18n();

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    setError(null);
    start(async () => {
      const res = await createInvitationAction({ email, role });
      if (res.ok) {
        toast.success(res.message ?? t("invitations.created"));
        setEmail("");
        setRole("member");
        onCreated();
      } else {
        setError(res.error);
      }
    });
  };

  return (
    <form onSubmit={submit} className="grid gap-5 px-5 pt-4">
      <div className="grid gap-2">
        <Label htmlFor="mobile-invite-email">{t("invitations.email")}</Label>
        <Input
          id="mobile-invite-email"
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            setError(null);
          }}
          required
          disabled={pending}
          aria-invalid={error ? true : undefined}
          className="h-11 rounded-xl text-base"
        />
      </div>

      <div className="grid gap-2">
        <Label id="mobile-invite-role-label">{t("invitations.role")}</Label>
        <ToggleGroup
          type="single"
          value={role}
          onValueChange={(value) => {
            if (!value) return;
            setRole(value as Role);
            setError(null);
          }}
          disabled={pending}
          aria-labelledby="mobile-invite-role-label"
          spacing={1}
          className="grid w-full grid-cols-3 rounded-xl border border-border/80 bg-muted/50 p-1"
        >
          {ROLES.map((r) => (
            <ToggleGroupItem
              key={r}
              value={r}
              className="h-10 w-full rounded-lg text-sm data-[state=on]:bg-card data-[state=on]:text-primary data-[state=on]:shadow-soft"
            >
              {t(`roles.${r}`)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <p className="text-xs leading-relaxed text-muted-foreground">{t(`roleDescriptions.${role}`)}</p>
      </div>

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>{error}</span>
        </p>
      )}

      <Button type="submit" disabled={pending || !email.trim()} className="h-11 w-full rounded-xl text-sm">
        {pending ? <Loader2 className="animate-spin" /> : <MailPlus />} {t("invitations.create")}
      </Button>
    </form>
  );
}
