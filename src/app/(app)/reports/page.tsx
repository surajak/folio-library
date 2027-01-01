import Link from "next/link";
import {
  BookMarked,
  CalendarDays,
  Clock,
  Coins,
  Download,
  LibraryBig,
  Receipt,
  Users,
  Wallet,
} from "lucide-react";
import { BookCover } from "@/components/book-cover";
import { PageHeader } from "@/components/books/bits";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { can } from "@/lib/permissions";
import { requirePermissionPage } from "@/lib/session";
import { getReport, REPORT_RANGES, type ReportRange } from "@/lib/stats";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getI18n } from "@/i18n/server";
import type { MessageKey } from "@/i18n";
import { GenreChart } from "../dashboard/charts";
import { ImportCsvButton } from "../books/import-csv";
import { CirculationChart, FinesChart } from "./report-charts";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("nav.reports") };
}

const RANGE_LABEL: Record<ReportRange, MessageKey> = { 30: "reports.last30", 90: "reports.last90", 365: "reports.last365" };
const CARD = "rounded-2xl shadow-soft ring-border/70";
const ACTION_BUTTON = "h-11 w-full justify-start rounded-xl sm:h-10";

function Kpi({
  icon: Icon,
  label,
  value,
  hint,
  tone,
}: {
  icon: typeof Users;
  label: string;
  value: React.ReactNode;
  hint?: string;
  tone?: "danger";
}) {
  const danger = tone === "danger";
  return (
    <div className="min-w-0 bg-card p-4 sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm text-muted-foreground">{label}</p>
        <Icon aria-hidden className={cn("size-4 shrink-0", danger ? "text-destructive" : "text-primary/80")} />
      </div>
      <p className={cn("mt-1 font-heading text-2xl leading-tight font-semibold break-words tabular-nums sm:text-3xl", danger && "text-destructive")}>
        {value}
      </p>
      {hint && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  );
}

function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">{children}</p>;
}

export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  const user = await requirePermissionPage("reports:view");
  const lib = user.library;
  const requested = Number((await searchParams).range);
  const days: ReportRange = (REPORT_RANGES as readonly number[]).includes(requested) ? (requested as ReportRange) : 90;
  const r = await getReport(days);
  const { t, date, money } = await getI18n();
  const m = (c: number) => money(c, lib.currency);
  const per = r.bucket === "month" ? t("reports.perMonth") : t("reports.perWeek");
  const s = r.summary;
  const exportHref = (type: string) => `/api/reports/export?type=${type}&range=${days}`;
  const canManageCatalogue = can(user.role, "books:manage");

  return (
    <div className="space-y-8">
      <PageHeader
        title={t("nav.reports")}
        description={t("reports.description", { library: lib.name, date: date(r.since, "medium") })}
        actions={
          <div className="grid w-full grid-cols-3 gap-1 rounded-2xl border bg-card p-1 text-sm shadow-soft sm:inline-flex sm:w-auto">
            {REPORT_RANGES.map((d) => {
              const active = d === days;
              return (
                <Link
                  key={d}
                  href={`/reports?range=${d}`}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex min-h-11 items-center justify-center rounded-xl px-2 py-1.5 text-center text-sm leading-tight font-medium transition-colors sm:min-h-9 sm:px-4",
                    active
                      ? "bg-primary text-primary-foreground shadow-soft"
                      : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                  )}
                >
                  {t(RANGE_LABEL[d])}
                </Link>
              );
            })}
          </div>
        }
      />

      <section className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl bg-border/70 shadow-soft ring-1 ring-border/70 md:grid-cols-4">
        <Kpi icon={BookMarked} label={t("charts.loans")} value={s.loans} hint={t("reports.loansHint", { titles: s.titlesBorrowed, borrowers: s.borrowers })} />
        <Kpi
          icon={Clock}
          label={t("reports.returnedLate")}
          value={`${s.lateRate}%`}
          hint={t("reports.lateHint", { late: s.lateReturns, returns: s.returns })}
          tone={s.lateRate > 25 ? "danger" : undefined}
        />
        <Kpi icon={CalendarDays} label={t("reports.avgLoan")} value={t("reports.days", { count: s.avgLoanDays })} hint={t("reports.loanPeriod", { count: lib.loanDays })} />
        <Kpi icon={Users} label={t("reports.newMembers")} value={s.newMembers} />
        <Kpi icon={Receipt} label={t("reports.finesCharged")} value={m(s.finesCharged)} />
        <Kpi icon={Wallet} label={t("reports.finesCollected")} value={m(s.finesCollected)} hint={s.finesWaived ? t("reports.waived", { amount: m(s.finesWaived) }) : undefined} />
        <Kpi icon={Coins} label={t("reports.outstanding")} value={m(s.finesOutstanding)} tone={s.finesOutstanding ? "danger" : undefined} />
        <Kpi
          icon={LibraryBig}
          label={t("reports.inCirculation")}
          value={r.collection.active}
          hint={
            [r.collection.lost && t("reports.lostCount", { count: r.collection.lost }), r.collection.withdrawn && t("reports.withdrawnCount", { count: r.collection.withdrawn })]
              .filter(Boolean)
              .join(", ") || undefined
          }
        />
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className={CARD}>
          <CardHeader>
            <CardTitle>{t("reports.circulation")}</CardTitle>
            <CardDescription>{t("reports.circulationHint", { per })}</CardDescription>
          </CardHeader>
          <CardContent>
            <CirculationChart data={r.periods} bucket={r.bucket as "week" | "month"} />
          </CardContent>
        </Card>
        <Card className={CARD}>
          <CardHeader>
            <CardTitle>{t("reports.finesCharged")}</CardTitle>
            <CardDescription>{t("reports.finesHint", { per })}</CardDescription>
          </CardHeader>
          <CardContent>
            <FinesChart data={r.periods} bucket={r.bucket as "week" | "month"} />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        <Card className={cn(CARD, "md:col-span-2 xl:col-span-1")}>
          <CardHeader>
            <CardTitle>{t("reports.genres")}</CardTitle>
            <CardDescription>{t("reports.shareOfLoans")}</CardDescription>
          </CardHeader>
          <CardContent>
            {r.genres.length ? (
              <GenreChart data={r.genres} className="aspect-auto h-80 w-full xl:h-96" />
            ) : (
              <EmptyNote>{t("reports.noLoans")}</EmptyNote>
            )}
          </CardContent>
        </Card>

        <Card className={CARD}>
          <CardHeader>
            <CardTitle>{t("dashboard.mostBorrowed")}</CardTitle>
          </CardHeader>
          <CardContent>
            {r.topBooks.length ? (
              <ol className="divide-y divide-border/60 text-sm">
                {r.topBooks.map((b, i) => (
                  <li key={b.id}>
                    <Link
                      href={`/books/${b.id}`}
                      className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-1.5 transition-colors hover:bg-secondary/50 focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:outline-none"
                    >
                      <span className="w-3.5 shrink-0 text-xs font-medium text-muted-foreground tabular-nums">{i + 1}</span>
                      <div aria-hidden="true" className="w-8 shrink-0">
                        <BookCover title={b.title} author={b.author} coverUrl={b.coverUrl} size="sm" className="rounded-md" />
                      </div>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{b.title}</span>
                        <span className="block truncate text-xs text-muted-foreground">{b.author}</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-secondary/70 px-2 py-0.5 text-xs font-medium text-secondary-foreground tabular-nums">{b.loans}</span>
                    </Link>
                  </li>
                ))}
              </ol>
            ) : (
              <EmptyNote>{t("reports.noLoans")}</EmptyNote>
            )}
          </CardContent>
        </Card>

        <Card className={CARD}>
          <CardHeader>
            <CardTitle>{t("reports.activeReaders")}</CardTitle>
          </CardHeader>
          <CardContent>
            {r.topMembers.length ? (
              <ol className="divide-y divide-border/60 text-sm">
                {r.topMembers.map((u, i) => (
                  <li key={u.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <span className="w-3.5 shrink-0 text-xs font-medium text-muted-foreground tabular-nums">{i + 1}</span>
                    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground">
                      {initials(u.name)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium">{u.name}</span>
                    <span className="shrink-0 rounded-full bg-secondary/70 px-2 py-0.5 text-xs font-medium text-secondary-foreground tabular-nums">{u.loans}</span>
                  </li>
                ))}
              </ol>
            ) : (
              <EmptyNote>{t("reports.noLoans")}</EmptyNote>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className={CARD}>
          <CardHeader>
            <CardTitle>{t("reports.condition")}</CardTitle>
            <CardDescription>{t("reports.inCirculation")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {r.collection.byCondition.map((c) => {
              const pct = r.collection.active ? (c.n / r.collection.active) * 100 : 0;
              const label = t(`conditions.${c.condition as "new" | "good" | "fair" | "poor" | "damaged"}`);
              return (
                <div key={c.condition} className="space-y-1.5">
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="font-medium">{label}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {c.n} · {Math.round(pct)}%
                    </span>
                  </div>
                  <div
                    role="progressbar"
                    aria-label={label}
                    aria-valuemin={0}
                    aria-valuemax={Math.max(r.collection.active, 1)}
                    aria-valuenow={c.n}
                    className="h-2 overflow-hidden rounded-full bg-muted"
                  >
                    <span
                      className={cn(
                        "block h-full rounded-full transition-[width]",
                        c.condition === "damaged" || c.condition === "poor" ? "bg-destructive/70" : c.condition === "fair" ? "bg-warning" : "bg-primary",
                      )}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>

        <Card className={CARD}>
          <CardHeader>
            <CardTitle>{t("reports.export")}</CardTitle>
            <CardDescription>{t("reports.exportHint")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Button variant="outline" asChild className={ACTION_BUTTON}>
              <a href={exportHref("summary")}>
                <Download /> {r.bucket === "month" ? t("reports.summaryMonth") : t("reports.summaryWeek")}
              </a>
            </Button>
            <Button variant="outline" asChild className={ACTION_BUTTON}>
              <a href={exportHref("loans")}>
                <Download /> {t("reports.everyLoan")}
              </a>
            </Button>
            <Button variant="outline" asChild className={ACTION_BUTTON}>
              <a href={exportHref("fines")}>
                <Download /> {t("loansPage.fines")}
              </a>
            </Button>
          </CardContent>
        </Card>

        {canManageCatalogue && (
          <Card className={CARD}>
            <CardHeader>
              <CardTitle>{t("nav.catalogue")}</CardTitle>
              <CardDescription>{t("reports.catalogueHint")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <Button variant="outline" asChild className={ACTION_BUTTON}>
                <a href="/api/books/export" download>
                  <Download /> {t("catalogue.exportCsv")}
                </a>
              </Button>
              <ImportCsvButton />
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
