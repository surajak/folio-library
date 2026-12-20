"use server";

import { revalidatePath } from "next/cache";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { MODE, assertDemoOnly } from "@/lib/mode";
import { getDb } from "@/lib/db/client";
import { activity, libraries, notifications } from "@/lib/db/schema";
import { seed } from "@/lib/db/seed";
import { authorize } from "@/lib/session";
import { librarySettingsInput } from "@/lib/validation";
import { getI18n } from "@/i18n/server";
import { activityText } from "@/i18n/stored";
import { run } from "./result";

export async function updateLibrarySettings(input: z.input<typeof librarySettingsInput>) {
  return run(async () => {
    const user = await authorize("settings:manage");
    const d = librarySettingsInput.parse(input);
    const db = await getDb();
    await db
      .update(libraries)
      .set({
        name: d.name,
        tagline: d.tagline,
        loanDays: d.loanDays,
        maxLoans: d.maxLoans,
        maxRenewals: d.maxRenewals,
        holdPickupDays: d.holdPickupDays,
        finePerDayCents: d.finePerDay,
        fineGraceDays: d.fineGraceDays,
        maxFineCents: d.maxFine,
        lostItemFeeCents: d.lostItemFee,
        blockAtCents: d.blockAt,
        currency: d.currency,
      })
      .where(eq(libraries.id, user.library.id));
    await db.insert(activity).values({
      libraryId: user.library.id,
      actorId: user.id,
      action: "library.settings",
      ...activityText("activity.librarySettings", { member: user.name, days: d.loanDays, books: d.maxLoans, renewals: d.maxRenewals }),
    });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.settingsSaved") };
  });
}

/** Demo only: restore the sample data (the nightly job does the same). */
export async function resetDemoData() {
  assertDemoOnly("resetDemoData", MODE);
  return run(async () => {
    await authorize("settings:manage");
    const db = await getDb();
    await seed(db, { reset: true });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.demoRestored") };
  });
}

export async function markNotificationsRead(ids?: string[]) {
  return run(async () => {
    const user = await authorize();
    const db = await getDb();
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt), ids?.length ? inArray(notifications.id, ids) : undefined));
    revalidatePath("/", "layout");
    return {};
  });
}
