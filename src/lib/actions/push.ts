"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { savePushPreferences } from "@/lib/push";
import { authorize } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import { run } from "./result";

const PushPreferencesInput = z.object({
  enabled: z.boolean(),
  categories: z.object({
    due_reminders: z.boolean(),
    waitlist_available: z.boolean(),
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
