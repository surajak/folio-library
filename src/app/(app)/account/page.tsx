import { PageHeader } from "@/components/books/bits";
import { getDb } from "@/lib/db/client";
import { getPushPreferences, publicVapidKey, pushConfigured } from "@/lib/push";
import { requireUser } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import { NotificationSettings } from "./notification-settings";

export async function generateMetadata() {
  const { t } = await getI18n();
  return { title: t("account.title") };
}

export default async function AccountPage() {
  const user = await requireUser();
  const db = await getDb();
  const { t } = await getI18n();
  const preferences = await getPushPreferences(db, user.id);

  return (
    <div className="space-y-8">
      <PageHeader title={t("account.title")} description={t("account.description")} />
      <div className="max-w-3xl">
        <NotificationSettings
          initial={preferences}
          publicKey={publicVapidKey()}
          configured={pushConfigured()}
          isAdmin={user.role === "admin"}
        />
      </div>
    </div>
  );
}
