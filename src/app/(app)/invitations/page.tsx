import { MailPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState, PageHeader } from "@/components/books/bits";
import { getDb } from "@/lib/db/client";
import { listInvitations } from "@/lib/invitations";
import { requirePermissionPage } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import { CreateInvitationForm, RevokeInvitationButton } from "./invitation-tools";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("nav.invitations") };
}

export default async function InvitationsPage() {
  const me = await requirePermissionPage("users:manage");
  const db = await getDb();
  const invites = await listInvitations(db);
  const { t, date } = await getI18n();

  return (
    <>
      <PageHeader title={t("invitations.title")} description={t("members.description", { library: me.library.name })} />

      <div className="mb-6">
        <CreateInvitationForm />
      </div>

      {invites.length === 0 ? (
        <EmptyState icon={<MailPlus className="size-5" />} title={t("invitations.empty")}>
          {t("invitations.emptyHint")}
        </EmptyState>
      ) : (
        <div className="overflow-hidden rounded-xl border bg-card">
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
                  <TableCell>
                    {t(`invitations.status${invite.status[0].toUpperCase()}${invite.status.slice(1)}` as "invitations.statusActive" | "invitations.statusClaimed" | "invitations.statusExpired" | "invitations.statusRevoked")}
                  </TableCell>
                  <TableCell className="text-muted-foreground">{date(invite.expiresAt, "medium")}</TableCell>
                  <TableCell className="text-right">
                    {(invite.status === "active" || invite.status === "expired") && <RevokeInvitationButton invitationId={invite.id} />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {invites.some((invite) => invite.status === "expired") && (
            <p className="border-t px-4 py-3 text-xs text-muted-foreground">{t("invitations.reissueHint")}</p>
          )}
        </div>
      )}
    </>
  );
}
