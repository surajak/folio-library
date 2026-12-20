"use client";

import { useState, useTransition } from "react";
import { BookUser, Crown, Library, Loader2 } from "lucide-react";
import { demoSignIn } from "@/lib/actions/auth";
type Role = "admin" | "librarian" | "member";
import { useI18n } from "@/i18n/client";

export const DEMO_ROLES: { role: Role; name: string; icon: typeof Crown }[] = [
  { role: "member", name: "Jordan", icon: BookUser },
  { role: "librarian", name: "Sam", icon: Library },
  { role: "admin", name: "Alex", icon: Crown },
];

export function DemoLoginButtons() {
  const { t } = useI18n();
  const [pending, startTransition] = useTransition();
  const [active, setActive] = useState<Role | null>(null);

  return DEMO_ROLES.map(({ role, name, icon: Icon }) => (
    <button
      key={role}
      type="button"
      disabled={pending}
      onClick={() => {
        setActive(role);
        startTransition(async () => demoSignIn(role));
      }}
      className="group flex items-start gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary/40 hover:bg-accent/60 disabled:opacity-60"
    >
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground group-hover:bg-primary group-hover:text-primary-foreground">
        {pending && active === role ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" />}
      </span>
      <span className="space-y-0.5">
        <span className="block text-sm font-medium">{name} · {t(`roles.${role}`)}</span>
        <span className="block text-xs text-muted-foreground">{t(`roleDescriptions.${role}`)}</span>
      </span>
    </button>
  ))
}
