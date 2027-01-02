import Link from "next/link";
import { desc, like, sql } from "drizzle-orm";
import { ChevronLeft, ChevronRight, History } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/books/bits";
import { getDb } from "@/lib/db/client";
import { activity } from "@/lib/db/schema";
import { requirePermissionPage } from "@/lib/session";
import { cn } from "@/lib/utils";
import { getI18n } from "@/i18n/server";
import type { MessageKey } from "@/i18n";
import { ActivityFeed } from "./activity-feed";
import { groupActivityByLocalDay, type ActivityItem } from "./group-activity";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("nav.activity") };
}

const FILTERS: [string, MessageKey][] = [
  ["", "activityPage.all"],
  ["loan", "activityPage.loans"],
  ["hold", "activityPage.holds"],
  ["book", "nav.catalogue"],
  ["copy", "activityPage.copies"],
  ["fine", "loansPage.fines"],
  ["user", "dashboard.members"],
];

const PAGE = 60;

export default async function ActivityPage({ searchParams }: PageProps<"/activity">) {
  const user = await requirePermissionPage("activity:view");
  const sp = await searchParams;
  const type = typeof sp.type === "string" && FILTERS.some(([k]) => k === sp.type) ? sp.type : "";
  const requested = typeof sp.page === "string" ? Number(sp.page) : 1;
  const requestedPage = Number.isInteger(requested) && requested > 0 ? requested : 1;
  const db = await getDb();
  const i18n = await getI18n();
  const { t } = i18n;
  const where = type ? like(activity.action, `${type}.%`) : undefined;
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(activity).where(where);
  const lastPage = Math.max(1, Math.ceil(total / PAGE));
  const page = Math.min(requestedPage, lastPage);
  const rows =
    total === 0
      ? []
      : await db.query.activity.findMany({ where, orderBy: desc(activity.createdAt), limit: PAGE, offset: (page - 1) * PAGE });

  const items: ActivityItem[] = rows.map((r) => ({
    id: r.id,
    action: r.action,
    bookId: r.bookId,
    message: r.message,
    i18n: r.i18n ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
  const initialGroups = groupActivityByLocalDay(items, i18n);
  const qs = (p: number) => `/activity?${new URLSearchParams({ ...(type && { type }), page: String(p) })}`;

  return (
    <>
      <PageHeader title={t("nav.activity")} description={t("activityPage.description", { library: user.library.name })} />
      <nav aria-label={t("activityPage.filters")} className="mb-6 flex flex-wrap gap-2">
        {FILTERS.map(([k, label]) => {
          const active = type === k;
          return (
            <Link
              key={k}
              href={k ? `/activity?type=${k}` : "/activity"}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex h-11 items-center rounded-full border px-4 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:h-9 sm:px-3.5",
                active
                  ? "border-primary bg-primary text-primary-foreground shadow-soft"
                  : "border-border/80 bg-card text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
              )}
            >
              {t(label)}
            </Link>
          );
        })}
      </nav>

      {rows.length === 0 ? (
        <EmptyState icon={<History className="size-5" />} title={type ? t("activityPage.emptyFiltered") : t("activityPage.emptyTitle")}>
          {t("activityPage.emptyHint")}
        </EmptyState>
      ) : (
        <>
          <ActivityFeed items={items} initialGroups={initialGroups} />
          <div className="mt-8 flex flex-col gap-3 border-t border-border/60 pt-5 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-muted-foreground tabular-nums">
              {t("activityPage.showing", { from: (page - 1) * PAGE + 1, to: Math.min(page * PAGE, total), total })}
            </p>
            {(page > 1 || page < lastPage) && (
              <nav aria-label={t("activityPage.pagination")} className="flex items-center gap-2">
                {page > 1 && (
                  <Link
                    href={qs(page - 1)}
                    className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border/80 bg-card px-3.5 text-sm font-medium shadow-soft transition-colors hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:h-9 sm:flex-none"
                  >
                    <ChevronLeft aria-hidden="true" className="size-4" />
                    {t("activityPage.newer")}
                  </Link>
                )}
                {page < lastPage && (
                  <Link
                    href={qs(page + 1)}
                    className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border/80 bg-card px-3.5 text-sm font-medium shadow-soft transition-colors hover:bg-secondary/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:h-9 sm:flex-none"
                  >
                    {t("activityPage.older")}
                    <ChevronRight aria-hidden="true" className="size-4" />
                  </Link>
                )}
              </nav>
            )}
          </div>
        </>
      )}
    </>
  );
}
