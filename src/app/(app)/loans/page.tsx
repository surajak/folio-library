import Link from "next/link";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { differenceInCalendarDays } from "date-fns";
import { BookMarked, Clock, History, Receipt } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BookCover } from "@/components/book-cover";
import { EmptyState, PageHeader } from "@/components/books/bits";
import { getDb } from "@/lib/db/client";
import { fines, holds, loans } from "@/lib/db/schema";
import { can } from "@/lib/permissions";
import { requireUser } from "@/lib/session";
import { cn } from "@/lib/utils";
import { BorrowReservedButton, CancelHoldButton, CheckInButton, MarkLostButton, RenewButton, ReturnRequestControl } from "../books/[id]/book-actions";
import { DeskCheckIn } from "./desk-check-in";
import { PendingRequests } from "./pending-requests";
import { MyRequests } from "./my-requests";
import { PendingReturnRequests } from "./pending-return-requests";
import { MyReturnRequests } from "./my-return-requests";
import { listMemberRequests, listPendingRequests } from "@/lib/borrow-requests";
import { listMemberReturnRequests, listPendingReturnRequests } from "@/lib/return-requests";
import { getI18n } from "@/i18n/server";
import type { Translator } from "@/i18n";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("nav.loans") };
}

function DueLabel({ dueAt, i18n: { t } }: { dueAt: Date; i18n: Translator }) {
  const days = differenceInCalendarDays(dueAt, new Date());
  if (days < 0) return <span className="font-medium text-destructive">{t("loans.overdueByDays", { count: -days })}</span>;
  if (days === 0) return <span className="font-medium text-warning">{t("loans.dueToday")}</span>;
  if (days <= 3) return <span className="font-medium text-[color-mix(in_oklch,var(--warning),black_20%)] dark:text-warning">{t("loans.dueInDays", { count: days })}</span>;
  return <span className="text-muted-foreground">{t("loans.dueOn", { date: dueAt })}</span>;
}

/** Share of the loan period that has passed, 0-100. */
function loanProgress(borrowedAt: Date, dueAt: Date) {
  const total = dueAt.getTime() - borrowedAt.getTime();
  const elapsed = Math.min(Math.max(Date.now() - borrowedAt.getTime(), 0), total);
  return total > 0 ? (elapsed / total) * 100 : 100;
}

export default async function LoansPage({ searchParams }: PageProps<"/loans">) {
  const user = await requireUser();
  const sp = await searchParams;
  const staff = can(user.role, "loans:manage");
  const view = staff && sp.view !== "mine" ? "desk" : "mine";
  const overdueOnly = sp.filter === "overdue";
  const db = await getDb();
  const lib = user.library;
  const i18n = await getI18n();
  const { t, rich, money, date } = i18n;

  const [myLoans, myHolds, myHistory, myFines, myRequests, myReturnRequests] = await Promise.all([
    db.query.loans.findMany({
      where: and(eq(loans.userId, user.id), isNull(loans.returnedAt)),
      with: { book: true, copy: { columns: { barcode: true } } },
      orderBy: asc(loans.dueAt),
    }),
    db.query.holds.findMany({
      where: and(eq(holds.userId, user.id), inArray(holds.status, ["waiting", "ready"])),
      with: { book: true },
      orderBy: asc(holds.createdAt),
    }),
    db.query.loans.findMany({
      where: and(eq(loans.userId, user.id), isNotNull(loans.returnedAt)),
      with: { book: true },
      orderBy: desc(loans.returnedAt),
      limit: 12,
    }),
    db.query.fines.findMany({
      where: eq(fines.userId, user.id),
      with: { loan: { with: { book: { columns: { title: true } } } } },
      orderBy: [sql`case when ${fines.status} = 'open' then 0 else 1 end`, desc(fines.createdAt)],
      limit: 10,
    }),
    listMemberRequests(db, user.id),
    listMemberReturnRequests(db, user.id),
  ]);

  const pendingReturnByLoan = new Map(
    myReturnRequests
      .filter((r) => r.status === "pending")
      .map((r) => [r.loanId, { id: r.id, expiresAt: r.expiresAt.toISOString() }]),
  );

  const tabs = staff && (
    <div className="flex rounded-lg border bg-card p-1 text-sm">
      {[
        ["desk", t("loansPage.desk")],
        ["mine", t("shell.myLoans")],
      ].map(([key, label]) => (
        <Link
          key={key}
          href={key === "desk" ? "/loans" : "/loans?view=mine"}
          className={cn("rounded-md px-3 py-1.5 font-medium", view === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          {label}
        </Link>
      ))}
    </div>
  );

  if (view === "desk") {
    const [active, queue, pendingRequests, pendingReturnRequests] = await Promise.all([
      db.query.loans.findMany({
        where: and(isNull(loans.returnedAt), overdueOnly ? lt(loans.dueAt, new Date()) : undefined),
        with: { book: true, user: true, copy: { columns: { barcode: true } } },
        orderBy: asc(loans.dueAt),
      }),
      db.query.holds.findMany({
        where: inArray(holds.status, ["waiting", "ready"]),
        with: { book: true, user: true },
        orderBy: asc(holds.createdAt),
      }),
      listPendingRequests(db),
      listPendingReturnRequests(db),
    ]);
    const overdueCount = active.filter((l) => l.dueAt < new Date()).length;

    return (
      <>
        <PageHeader title={t("nav.loans")} description={t("loansPage.deskDescription", { library: lib.name })} actions={tabs} />
        {pendingReturnRequests.length > 0 && (
          <div className="mb-4">
            <PendingReturnRequests requests={pendingReturnRequests} />
          </div>
        )}
        <DeskCheckIn example={active[0]?.copy.barcode} />
        <div className="mb-4">
          <PendingRequests requests={pendingRequests} />
        </div>
        <div className="mb-4 flex gap-2 text-sm">
          <Link href="/loans" className={cn("rounded-full border px-3 py-1", !overdueOnly && "border-primary bg-accent text-accent-foreground")}>
            {t("loansPage.allActive")}
          </Link>
          <Link href="/loans?filter=overdue" className={cn("rounded-full border px-3 py-1", overdueOnly && "border-destructive bg-destructive/10 text-destructive")}>
            {t("loans.overdue")}{overdueCount ? ` (${overdueCount})` : ""}
          </Link>
        </div>
        {active.length === 0 ? (
          <EmptyState icon={<BookMarked className="size-5" />} title={overdueOnly ? t("loansPage.nothingOverdue") : t("loansPage.noActive")}>
            {overdueOnly ? t("loansPage.allOnTime") : t("loansPage.noActiveBody")}
          </EmptyState>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead>{t("loansPage.book")}</TableHead>
                  <TableHead>{t("loansPage.member")}</TableHead>
                  <TableHead className="hidden md:table-cell">{t("loansPage.borrowed")}</TableHead>
                  <TableHead>{t("loansPage.due")}</TableHead>
                  <TableHead className="text-right">{t("copies.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {active.map((l) => (
                  <TableRow key={l.id} className={cn(l.dueAt < new Date() && "bg-destructive/[0.04]")}>
                    <TableCell>
                      <Link href={`/books/${l.book.id}`} className="flex items-center gap-3 hover:text-primary">
                        <BookCover title={l.book.title} author={l.book.author} coverUrl={l.book.coverUrl} size="sm" className="w-8 shrink-0" />
                        <span className="min-w-0">
                          <span className="block max-w-56 truncate font-medium">{l.book.title}</span>
                          <span className="font-mono text-xs text-muted-foreground">{l.copy.barcode}</span>
                        </span>
                      </Link>
                    </TableCell>
                    <TableCell>{l.user.name ?? l.user.email}</TableCell>
                    <TableCell className="hidden text-muted-foreground md:table-cell">{date(l.borrowedAt)}</TableCell>
                    <TableCell>
                      <DueLabel dueAt={l.dueAt} i18n={i18n} />
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <RenewButton loanId={l.id} disabled={l.renewals >= lib.maxRenewals} />
                        {l.dueAt < new Date() && <MarkLostButton loanId={l.id} barcode={l.copy.barcode} fee={money(lib.lostItemFeeCents, lib.currency)} />}
                        <CheckInButton loanId={l.id} />
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        <h2 className="mt-10 mb-4 text-xl font-semibold">{t("loansPage.waitlists")}</h2>
        {queue.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("loansPage.noOneWaiting")}</p>
        ) : (
          <div className="overflow-hidden rounded-xl border bg-card">
            <Table>
              <TableBody>
                {queue.map((h) => (
                  <TableRow key={h.id}>
                    <TableCell>
                      <Link href={`/books/${h.book.id}`} className="font-medium hover:text-primary">
                        {h.book.title}
                      </Link>
                    </TableCell>
                    <TableCell>{h.user.name ?? h.user.email}</TableCell>
                    <TableCell>
                      {h.status === "ready" ? (
                        <Badge className="bg-success/15 text-success">{h.expiresAt ? t("loansPage.pickupUntil", { date: h.expiresAt }) : t("bookPage.readySoon")}</Badge>
                      ) : (
                        <span className="text-sm text-muted-foreground">{t("loansPage.waitingSince", { date: h.createdAt })}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <CancelHoldButton holdId={h.id} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </>
    );
  }

  // Member view
  const owed = myFines.filter((f) => f.status === "open").reduce((sum, f) => sum + f.amountCents, 0);
  const rules = [
    t("loansPage.rules", { library: lib.name, days: lib.loanDays, count: lib.maxRenewals }),
    lib.finePerDayCents
      ? lib.fineGraceDays
        ? t("loansPage.rulesFineGrace", { amount: { cents: lib.finePerDayCents, currency: lib.currency }, count: lib.fineGraceDays })
        : t("loansPage.rulesFine", { amount: { cents: lib.finePerDayCents, currency: lib.currency } })
      : "",
  ].join(" ");
  return (
    <>
      <PageHeader title={t("shell.myLoans")} description={rules.trim()} actions={tabs} />
      <section className="space-y-4">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <BookMarked className="size-5 text-primary" /> {t("loansPage.current")}
        </h2>
        {myLoans.length === 0 ? (
          <EmptyState icon={<BookMarked className="size-5" />} title={t("loansPage.nothingBorrowed")}>
            {rich("loansPage.nothingBorrowedBody", {
              catalogue: (
                <Link href="/books" className="text-primary underline">
                  {t("loansPage.catalogueLink")}
                </Link>
              ),
              librarian: (
                <Link href="/assistant" className="text-primary underline">
                  {t("loansPage.librarianLink")}
                </Link>
              ),
            })}
          </EmptyState>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {myLoans.map((l) => {
              const overdue = l.dueAt < new Date();
              return (
                <Card key={l.id} className={cn("py-4", overdue && "border-destructive/40")}>
                  <CardContent className="flex gap-4 px-4">
                    <Link href={`/books/${l.book.id}`}>
                      <BookCover title={l.book.title} author={l.book.author} coverUrl={l.book.coverUrl} size="sm" className="w-16 shrink-0" />
                    </Link>
                    <div className="min-w-0 flex-1 space-y-2">
                      <div>
                        <Link href={`/books/${l.book.id}`} className="line-clamp-1 font-medium hover:text-primary">
                          {l.book.title}
                        </Link>
                        <p className="text-sm text-muted-foreground">{l.book.author}</p>
                      </div>
                      <Progress value={loanProgress(l.borrowedAt, l.dueAt)} className={cn("h-1.5", overdue && "[&>div]:bg-destructive")} />
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <DueLabel dueAt={l.dueAt} i18n={i18n} />
                        <div className="flex gap-1">
                          <RenewButton loanId={l.id} disabled={l.renewals >= lib.maxRenewals} />
                          <ReturnRequestControl loanId={l.id} request={pendingReturnByLoan.get(l.id) ?? null} />
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <div className="mt-10 space-y-6">
        <MyRequests requests={myRequests} />
        <MyReturnRequests requests={myReturnRequests} />
      </div>

      <section className="mt-10 space-y-4">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <Clock className="size-5 text-primary" /> {t("loansPage.holds")}
        </h2>
        {myHolds.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("loansPage.noHolds")}</p>
        ) : (
          <ul className="divide-y rounded-xl border bg-card">
            {myHolds.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <Link href={`/books/${h.book.id}`} className="flex items-center gap-3 font-medium hover:text-primary">
                  <BookCover title={h.book.title} author={h.book.author} coverUrl={h.book.coverUrl} size="sm" className="w-9" />
                  {h.book.title}
                </Link>
                <div className="flex items-center gap-2">
                  {h.status === "ready" ? (
                    <>
                      <Badge className="bg-success/15 text-success">{h.expiresAt ? t("bookActions.reservedUntil", { date: h.expiresAt }) : t("bookActions.reserved")}</Badge>
                      <BorrowReservedButton bookId={h.book.id} />
                    </>
                  ) : (
                    <Badge variant="secondary">{t("loansPage.waitingSince", { date: h.createdAt })}</Badge>
                  )}
                  <CancelHoldButton holdId={h.id} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="fines" className="mt-10 scroll-mt-20 space-y-4">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <Receipt className="size-5 text-primary" /> {t("loansPage.fines")}
          {owed > 0 && (
            <Badge variant="outline" className="border-destructive/40 text-destructive">
              {t("loansPage.owed", { amount: money(owed, lib.currency) })}
            </Badge>
          )}
        </h2>
        {myFines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("loansPage.noFines")}</p>
        ) : (
          <>
            {lib.blockAtCents > 0 && owed >= lib.blockAtCents && (
              <p className="rounded-lg border border-destructive/30 bg-destructive/8 px-4 py-3 text-sm">
                {t("loansPage.paused", { amount: money(lib.blockAtCents, lib.currency), library: lib.name })}
              </p>
            )}
            <ul className="divide-y rounded-xl border bg-card text-sm">
              {myFines.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span className="min-w-0">
                    <span className="block font-medium">
                      {t(`fineReasons.${f.reason}`)}
                      {f.loan?.book ? <span className="font-normal text-muted-foreground"> · {f.loan.book.title}</span> : null}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {date(f.createdAt, "medium")}
                      {f.note ? ` · ${f.note}` : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-3">
                    <span className="font-medium tabular-nums">{money(f.amountCents, lib.currency)}</span>
                    <Badge variant={f.status === "open" ? "outline" : "secondary"} className={cn(f.status === "open" && "border-destructive/40 text-destructive")}>
                      {t(`fineStatus.${f.status}`)}
                    </Badge>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="mt-10 space-y-4">
        <h2 className="flex items-center gap-2 text-xl font-semibold">
          <History className="size-5 text-primary" /> {t("loansPage.history")}
        </h2>
        {myHistory.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("loansPage.noHistory")}</p>
        ) : (
          <ul className="grid grid-cols-3 gap-4 sm:grid-cols-4 md:grid-cols-6">
            {myHistory.map((l) => (
              <li key={l.id}>
                <Link href={`/books/${l.book.id}`} className="group block space-y-1.5">
                  <BookCover
                    title={l.book.title}
                    author={l.book.author}
                    coverUrl={l.book.coverUrl}
                    size="sm"
                    className="transition-transform duration-200 group-hover:-translate-y-1 group-hover:rotate-[-0.6deg]"
                  />
                  <p className="line-clamp-1 text-xs font-medium group-hover:text-primary">{l.book.title}</p>
                  <p className="text-[0.7rem] text-muted-foreground">{t("loansPage.returnedOn", { date: l.returnedAt! })}</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
