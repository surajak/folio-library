"use client";

import Link from "next/link";
import { useMemo, useSyncExternalStore } from "react";
import {
  Archive,
  BellRing,
  BookCheck,
  BookCopy,
  BookDown,
  BookPlus,
  BookUp,
  Building2,
  HandCoins,
  MailPlus,
  MailX,
  Pencil,
  Receipt,
  RefreshCw,
  SearchX,
  Settings,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
  UserCheck,
  UserPlus,
  XCircle,
  TimerOff,
  PackageCheck,
  type LucideIcon,
} from "lucide-react";
import { useI18n } from "@/i18n/client";
import { renderStored } from "@/i18n/stored";
import type { Translator } from "@/i18n";
import { cn } from "@/lib/utils";
import { groupActivityByLocalDay, type ActivityGroup, type ActivityItem } from "./group-activity";

const ICONS: Record<string, LucideIcon> = {
  "loan.borrow": BookUp,
  "loan.request.fulfilled": PackageCheck,
  "loan.request.withdrawn": Undo2,
  "loan.request.expired": TimerOff,
  "loan.return": BookCheck,
  "loan.return.requested": BookDown,
  "loan.return.confirmed": BookCheck,
  "loan.return.withdrawn": Undo2,
  "loan.return.expired": TimerOff,
  "loan.renew": RefreshCw,
  "hold.place": BellRing,
  "hold.ready": BellRing,
  "book.create": BookPlus,
  "book.update": Pencil,
  "book.delete": Trash2,
  "book.import": Upload,
  "user.join": UserPlus,
  "user.role": ShieldCheck,
  "user.invite": MailPlus,
  "user.inviteRevoke": MailX,
  "user.inviteClaim": UserCheck,
  "copy.add": BookCopy,
  "copy.update": Archive,
  "copy.lost": SearchX,
  "fine.add": Receipt,
  "fine.paid": HandCoins,
  "fine.waived": XCircle,
  "library.settings": Settings,
  "library.create": Building2,
};

function toneFor(action: string) {
  if (action === "book.delete" || action === "copy.lost" || action === "loan.request.expired" || action === "loan.return.expired") {
    return "bg-destructive/10 text-destructive";
  }
  if (action === "fine.paid") return "bg-success/12 text-success";
  if (action === "fine.waived") return "bg-muted text-muted-foreground";
  if (action.startsWith("loan.")) return "bg-primary/10 text-primary";
  if (action.startsWith("hold.")) return "bg-accent text-accent-foreground";
  if (action.startsWith("fine.")) return "bg-warning/15 text-[color-mix(in_oklch,var(--warning),black_25%)] dark:text-warning";
  if (action.startsWith("user.")) return "bg-success/12 text-success";
  if (action.startsWith("book.") || action.startsWith("copy.")) return "bg-secondary text-secondary-foreground";
  if (action.startsWith("library.")) return "bg-muted text-muted-foreground";
  return "bg-accent text-accent-foreground";
}

function ActivityRow({ item, i18n }: { item: ActivityItem; i18n: Translator }) {
  const Icon = ICONS[item.action] ?? Pencil;
  const text = renderStored(i18n, item.i18n, item.message);
  return (
    <li className="flex items-start gap-3 px-4 py-3.5 sm:gap-4 sm:px-5">
      <span aria-hidden="true" className={cn("mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full", toneFor(item.action))}>
        <Icon className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
        {item.bookId ? (
          <Link
            href={`/books/${item.bookId}`}
            className="rounded-sm text-sm leading-relaxed break-words transition-colors hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {text}
          </Link>
        ) : (
          <p className="text-sm leading-relaxed break-words">{text}</p>
        )}
        <time
          dateTime={item.createdAt}
          title={i18n.date(item.createdAt, "dateTime")}
          className="shrink-0 text-xs text-muted-foreground tabular-nums"
        >
          {i18n.date(item.createdAt, "time")}
        </time>
      </div>
    </li>
  );
}

const subscribe = () => () => {};
const getClientSnapshot = () => true;
const getServerSnapshot = () => false;

export function ActivityFeed({ items, initialGroups }: { items: ActivityItem[]; initialGroups: ActivityGroup[] }) {
  const i18n = useI18n();
  const mounted = useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
  const groups = useMemo(
    () => (mounted ? groupActivityByLocalDay(items, i18n) : initialGroups),
    [mounted, items, i18n, initialGroups],
  );

  return (
    <div className="space-y-8">
      {groups.map((group) => (
        <section key={group.key} aria-labelledby={`activity-day-${group.key}`}>
          <div className="mb-3 flex items-center gap-3">
            <h2 id={`activity-day-${group.key}`} className="text-lg font-semibold">
              {group.label}
            </h2>
            <span className="rounded-full bg-secondary/70 px-2 py-0.5 text-xs font-medium text-secondary-foreground tabular-nums">{group.items.length}</span>
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
          </div>
          <ol className="divide-y divide-border/60 overflow-hidden rounded-2xl border border-border/70 bg-card shadow-soft">
            {group.items.map((item) => (
              <ActivityRow key={item.id} item={item} i18n={i18n} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}
