import { DatabaseZap, Mail } from "lucide-react";
import { DEMO_MODE } from "@/auth";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/books/bits";
import { emailConfigured } from "@/lib/email";
import { getI18n } from "@/i18n/server";
import { requirePermissionPage } from "@/lib/session";
import { ResetDemoButton, SettingsForm } from "./settings-forms";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("nav.settings") };
}

const money = (cents: number) => (cents / 100).toFixed(2);

export default async function SettingsPage() {
  const user = await requirePermissionPage("settings:manage");
  const l = user.library;
  const { t, rich } = await getI18n();

  return (
    <div className="space-y-10">
      <PageHeader title={t("nav.settings")} description={t("settings.description", { library: l.name })} />

      <SettingsForm
        key={l.id}
        initial={{
          name: l.name,
          tagline: l.tagline ?? "",
          loanDays: String(l.loanDays),
          maxLoans: String(l.maxLoans),
          maxRenewals: String(l.maxRenewals),
          holdPickupDays: String(l.holdPickupDays),
          finePerDay: money(l.finePerDayCents),
          fineGraceDays: String(l.fineGraceDays),
          maxFine: money(l.maxFineCents),
          lostItemFee: money(l.lostItemFeeCents),
          blockAt: money(l.blockAtCents),
          currency: l.currency,
        }}
      />


      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Mail className="size-5 text-primary" /> {t("settings.reminders")}
            </CardTitle>
            <CardDescription>{t("settings.remindersBody")}</CardDescription>
          </CardHeader>
          <CardContent className="text-sm">
            {emailConfigured() ? (
              <p>
                <Badge className="bg-success/15 text-success">{t("settings.emailOn")}</Badge> {t("settings.emailOnBody")}
              </p>
            ) : (
              <p className="text-muted-foreground">
                <Badge variant="outline">{t("settings.inAppOnly")}</Badge>{" "}
                {rich("settings.emailOffBody", { key: <code className="font-mono">RESEND_API_KEY</code>, from: <code className="font-mono">EMAIL_FROM</code> })}
              </p>
            )}
          </CardContent>
        </Card>

        {DEMO_MODE && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <DatabaseZap className="size-5 text-primary" /> {t("settings.demoData")}
              </CardTitle>
              <CardDescription>{t("settings.demoDataBody")}</CardDescription>
            </CardHeader>
            <CardContent>
              <ResetDemoButton />
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
