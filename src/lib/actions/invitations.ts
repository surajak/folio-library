"use server";

import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { sendInvitationEmail } from "@/lib/invitation-email";
import { createInvitation, normalizeEmail, revokeInvitation } from "@/lib/invitations";
import { authorize } from "@/lib/session";
import { invitationInput } from "@/lib/validation";
import { run } from "./result";

/**
 * Invites someone to the library. If they don't have an account yet, a non-demo user record
 * is created for their email so the audit trail has a subject; no role is granted until claim.
 */
export async function createInvitationAction(input: z.input<typeof invitationInput>) {
  return run(async () => {
    const admin = await authorize("users:manage");
    const data = invitationInput.parse(input);
    const email = normalizeEmail(data.email);
    const db = await getDb();
    let invitee = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (!invitee) [invitee] = await db.insert(users).values({ email }).returning();
    const invite = await createInvitation(db, { email, role: data.role, createdBy: admin.id, subjectUserId: invitee.id });
    await sendInvitationEmail(db, invite);
    revalidatePath("/invitations");
    return {};
  });
}

/** Revokes an active invitation in the current library. */
export async function revokeInvitationAction(invitationId: string) {
  return run(async () => {
    await authorize("users:manage");
    const db = await getDb();
    await revokeInvitation(db, invitationId);
    revalidatePath("/invitations");
    return {};
  });
}
