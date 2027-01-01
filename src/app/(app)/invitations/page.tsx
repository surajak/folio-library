import { CalendarDays, MailPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, PageHeader } from "@/components/books/bits";
import { getDb } from "@/lib/db/client";
import { listInvitations, type InvitationView } from "@/lib/invitations";
import { requirePermissionPage } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import type { MessageKey } from "@/i18n";
import { cn } from "@/lib/utils";
import { CreateInvitationForm, MobileInvite, RevokeInvitationButton } from "./invitation-tools";

const STATUS_LABEL: Record<InvitationView["status"], MessageKey> = {
  active: "invitations.statusActive",
  claimed: "invitations.statusClaimed",
  expired: "invitations.statusExpired",
  revoked: "invitations.statusRevoked",
};

const STATUS_PILL: Record<InvitationView["status"], string> = {
  active: "bg-success/12 text-success",
  claimed: "bg-accent text-accent-foreground",
  expired: "bg-warning/15 text-[color-mix(in_oklch,var(--warning),black_25%)] dark:text-warning",
  revoked: "bg-muted text-muted-foreground",
};

const STATUS_DOT: Record<InvitationView["status"], string> = {
  active: "bg-success",
  claimed: "bg-primary",
  expired: "bg-warning",
  revoked: "bg-muted-foreground/60",
};

function StatusPill({ status, label }: { status: InvitationView["status"]; label: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap", STATUS_PILL[status])}>
      <span className={cn("size-1.5 rounded-full", STATUS_DOT[status])} aria-hidden />
      {label}
    </span>
  );
}

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("nav.invitations") };
}

export default async function InvitationsPage() {
  const me = await requirePermissionPage("users:manage");
  const db = await getDb();
  const invites = await listInvitations(db);
  const { t, date } = await getI18n();
  const hasExpired = invites.some((invite) => invite.status === "expired");

  return (
    <>
      <PageHeader title={t("invitations.title")} description={t("members.description", { library: me.library.name })} />

      <div className="mb-6 hidden md:block">
        <CreateInvitationForm />
      </div>

      {invites.length === 0 ? (
        <EmptyState icon={<MailPlus className="size-5" />} title={t("invitations.empty")}>
          {t("invitations.emptyHint")}
        </EmptyState>
      ) : (
        <>
          <div className="pb-24 md:hidden">
            <ul className="grid gap-3">
              {invites.map((invite) => (
                <li key={invite.id} className="rounded-xl border bg-card p-4 shadow-soft">
                  <p className="text-base leading-snug font-medium wrap-anywhere">{invite.email}</p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <Badge variant="secondary">{t(`roles.${invite.role}`)}</Badge>
                    <StatusPill status={invite.status} label={t(STATUS_LABEL[invite.status])} />
                  </div>
                  {(invite.status === "active" || invite.status === "expired") && (
                    <p className="mt-2.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                      <CalendarDays className="size-3.5 shrink-0" aria-hidden />
                      <span>
                        {t("invitations.expires")}{" "}
                        <time dateTime={invite.expiresAt.toISOString()} className="tabular-nums">
                          {date(invite.expiresAt, "medium")}
                        </time>
                      </span>
                    </p>
                  )}
                  {(invite.status === "active" || invite.status === "expired") && (
                    <div className="mt-3 flex justify-end border-t border-border/60 pt-2">
                      <RevokeInvitationButton invitationId={invite.id} className="h-11 rounded-lg px-3.5 text-sm" />
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {hasExpired && <p className="mt-4 px-1 text-xs text-muted-foreground">{t("invitations.reissueHint")}</p>}
          </div>

          <div className="hidden overflow-hidden rounded-xl border bg-card md:block">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead>{t("invitations.email")}</TableHead>
                  <TableHead>{t("invitations.role")}</TableHead>
                  <TableHead>{t("invitations.status")}</TableHead>
                  <TableHead>{t("invitations.expires")}</TableHead>
                  <TableHead className="text-right" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {invites.map((invite) => (
                  <TableRow key={invite.id}>
                    <TableCell className="font-medium">{invite.email}</TableCell>
                    <TableCell><Badge variant="secondary">{t(`roles.${invite.role}`)}</Badge></TableCell>
                    <TableCell>{t(STATUS_LABEL[invite.status])}</TableCell>
                    <TableCell className="text-muted-foreground">{date(invite.expiresAt, "medium")}</TableCell>
                    <TableCell className="text-right">
                      {(invite.status === "active" || invite.status === "expired") && <RevokeInvitationButton invitationId={invite.id} />}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {hasExpired && (
              <p className="border-t px-4 py-3 text-xs text-muted-foreground">{t("invitations.reissueHint")}</p>
            )}
          </div>
        </>
      )}

      <MobileInvite />
    </>
  );
}
