"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { authorize } from "@/lib/session";
import { personInput } from "@/lib/validation";
import { getI18n } from "@/i18n/server";
import { run } from "@/lib/actions/result";
import { MODE, assertDemoOnly } from "@/lib/mode";
import { addPerson } from "./person";
import { seedDemo } from "./seed";

export async function addDemoPerson(input: z.input<typeof personInput>) {
  assertDemoOnly("addPerson", MODE);
  return run(async () => {
    await authorize("users:manage");
    const data = personInput.parse(input);
    const db = await getDb();
    const person = await addPerson(db, { ...data, name: data.name ?? undefined });
    revalidatePath("/members");
    const { t } = await getI18n();
    return { message: t("actions.personAdded", { person: person.name ?? person.email, role: t(`roles.${data.role}`) }) };
  });
}

export async function resetDemoAction() {
  assertDemoOnly("resetDemoData", MODE);
  return run(async () => {
    await authorize("settings:manage");
    await seedDemo(await getDb());
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.demoRestored") };
  });
}
