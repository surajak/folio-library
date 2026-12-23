import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { auth } from "@/auth";
import { getDb } from "@/lib/db/client";
import { users, type Library, type Role } from "@/lib/db/schema";
import { can, type Permission } from "@/lib/permissions";
import { getLibrarySettings } from "@/lib/settings";
import { AppError } from "@/lib/errors";

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  image: string | null;
  /** Global role for the current user. */
  role: Role;
  /** Single library settings row. */
  library: Library;
};

export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const session = await auth();
  const uid = session?.user?.id;
  if (!uid) return null;
  const db = await getDb();
  const account = await db.query.users.findFirst({ where: eq(users.id, uid) });
  if (!account || !account.role) return null;

  const library = await getLibrarySettings(db);
  if (!library) return null;

  return {
    id: account.id,
    name: account.name ?? account.email ?? "Reader",
    email: account.email,
    image: account.image ?? null,
    role: account.role,
    library,
  };
});

/** For pages: redirect signed-out users to login and uninvited users to no-access. */
export async function requireUser(): Promise<CurrentUser> {
  const session = await auth();
  if (!session) redirect("/login");
  const user = await getCurrentUser();
  if (!user) redirect("/no-access");
  return user;
}

/** For pages: send users without the permission back to the dashboard. */
export async function requirePermissionPage(permission: Permission): Promise<CurrentUser> {
  const user = await requireUser();
  if (!can(user.role, permission)) redirect("/dashboard?denied=1");
  return user;
}

/** A permission or sign-in problem, with a message key for the UI. */
export class ActionError extends AppError {}

/** For server actions: throw instead of redirecting. Permissions are checked against the current library. */
export async function authorize(permission?: Permission): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new ActionError("errors.signInFirst");
  if (permission && !can(user.role, permission)) {
    throw new ActionError("errors.noPermission");
  }
  return user;
}
