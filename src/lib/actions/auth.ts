"use server";

import { signIn, signOut } from "@/auth";
import type { Role } from "@/lib/db/schema";

export async function demoSignIn(role: Role) {
  await signIn("demo", { role, redirectTo: "/dashboard" });
}

/** Production sign-in. */
export async function signInWithGoogleAction() {
  await signIn("google", { redirectTo: "/dashboard" });
}

export async function signOutAction() {
  await signOut({ redirectTo: "/login" });
}
