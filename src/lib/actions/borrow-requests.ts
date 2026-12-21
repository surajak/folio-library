"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { can } from "@/lib/permissions";
import { checkoutBorrowRequest, createBorrowRequest, withdrawBorrowRequest } from "@/lib/borrow-requests";
import { authorize } from "@/lib/session";
import { getI18n } from "@/i18n/server";
import { run } from "./result";

/** A member asks for a book. No loan exists until a staff member checks it out. */
export async function requestBook(bookId: string) {
  return run(async () => {
    const user = await authorize();
    const db = await getDb();
    await createBorrowRequest(db, { bookId, userId: user.id });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.requestSubmitted") };
  });
}

/** Staff fulfil a pending request: create the loan and close the request in one step. */
export async function checkoutBorrowRequestAction(requestId: string) {
  return run(async () => {
    const user = await authorize("loans:manage");
    const db = await getDb();
    const res = await checkoutBorrowRequest(db, { requestId, actorId: user.id });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return {
      message: t("actions.requestCheckedOut", { title: res.title, member: res.memberName, barcode: res.barcode }),
    };
  });
}

/** The owner or a staff member closes a pending request without creating a loan. */
export async function withdrawBorrowRequestAction(requestId: string) {
  return run(async () => {
    const user = await authorize();
    const db = await getDb();
    await withdrawBorrowRequest(db, { requestId, actorId: user.id, isStaff: can(user.role, "loans:manage") });
    revalidatePath("/", "layout");
    const { t } = await getI18n();
    return { message: t("actions.requestWithdrawn") };
  });
}
