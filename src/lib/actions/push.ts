"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { AppError } from "@/lib/errors";
import { savePushPreferences, sendTestPush } from "@/lib/push";
import { authorize } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import { run } from "./result";

const PushPreferencesInput = z.object({
  enabled: z.boolean(),
  categories: z.object({
    due_reminders: z.boolean(),
    waitlist_available: z.boolean(),
    new_arrivals: z.boolean().optional(),
  }),
});

export async function updatePushPreferences(input: z.input<typeof PushPreferencesInput>) {
  return run(async () => {
    const user = await authorize();
    const data = PushPreferencesInput.parse(input);
    const db = await getDb();
    await savePushPreferences(db, user.id, data);
    revalidatePath("/account");
    const { t } = await getI18n();
    return { message: t("actions.pushSaved") };
  });
}

/** Admin-only: sends a test push to the signed-in admin's own subscribed browsers. */
export async function sendTestPushToMe() {
  return run(async () => {
    const user = await authorize("settings:manage");
    const result = await sendTestPush(await getDb(), user.id);
    const { t } = await getI18n();
    if (result.skipped) throw new AppError("push.notConfiguredBody");
    if (result.noSubscriptions) throw new AppError("push.testNoSubscription");
    if (result.sent === 0) {
      if (result.removed > 0 && result.failed === 0) throw new AppError("push.testExpired");
      throw new AppError("push.testFailed");
    }
    const data = { sent: result.sent, failed: result.failed, removed: result.removed };
    if (result.failed > 0) {
      return {
        message: t("actions.pushTestSentPartial", { count: result.sent, sent: result.sent, failed: result.failed }),
        data,
      };
    }
    return { message: t("actions.pushTestSent", { count: result.sent }), data };
  });
}
