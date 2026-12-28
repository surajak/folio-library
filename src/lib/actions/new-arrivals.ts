"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { processNewArrivalNotifications } from "@/lib/new-arrivals";
import { authorize } from "@/lib/session";
import { run } from "./result";

/** Lightweight authenticated activity hook: flushes queued new-arrival digests globally. */
export async function processNewArrivalsActivity() {
  return run(async () => {
    await authorize();
    const result = await processNewArrivalNotifications(await getDb());
    if (result.notifications > 0) revalidatePath("/", "layout");
    return { data: result };
  });
}
