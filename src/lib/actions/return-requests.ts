"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { can } from "@/lib/permissions";
import { confirmReturnRequest, createReturnRequest, withdrawReturnRequest } from "@/lib/return-requests";
import { authorize } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import { run } from "./result";

/** A member signals they are bringing a borrowed book back. No state changes until staff confirm. */
export async function requestReturn(loanId: string) {
  return run(async () => {
    const user = await authorize();
    const db = await getDb();
    await createReturnRequest(db, { loanId, userId: user.id });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.returnRequested") };
  });
}

/** Staff confirm a pending return request and check the book back in. */
export async function confirmReturnRequestAction(requestId: string) {
  return run(async () => {
    const user = await authorize("loans:manage");
    const db = await getDb();
    const res = await confirmReturnRequest(db, { requestId, actorId: user.id });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return {
      message: t("actions.returnRequestConfirmed", {
        title: res.title,
        barcode: res.barcode,
        member: res.memberName,
      }),
    };
  });
}

/** The owner or a staff member closes a pending return request. */
export async function withdrawReturnRequestAction(requestId: string) {
  return run(async () => {
    const user = await authorize();
    const db = await getDb();
    await withdrawReturnRequest(db, {
      requestId,
      actorId: user.id,
      isStaff: can(user.role, "loans:manage"),
    });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.returnRequestWithdrawn") };
  });
}
