"use server";

import { cookies } from "next/headers";
import { signIn, signOut } from "@/auth";
import { LIBRARY_COOKIE } from "@/lib/tenancy";
import type { Role } from "@/lib/db/schema";

export async function demoSignIn(role: Role) {
  await signIn("demo", { role, redirectTo: "/dashboard" });
}

/**
 * Production sign-in. Clear the library cookie first so getCurrentUser() falls
 * back to the earliest-created claimed library after a multi-library claim.
 */
export async function signInWithGoogleAction() {
  const cookieStore = await cookies();
  cookieStore.delete(LIBRARY_COOKIE);
  await signIn("google", { redirectTo: "/dashboard" });
}

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}
