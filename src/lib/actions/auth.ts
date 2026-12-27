"use server";

import { signIn, signOut } from "@/auth";
import { isProduction } from "@/lib/mode";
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

/** Sign out and start Google sign-in with the account chooser so another account can be picked. */
export async function switchAccountAction() {
  if (!isProduction) {
    await signOut({ redirectTo: "/login" });
    return;
  }
  await signOut({ redirect: false });
  await signIn("google", { redirectTo: "/dashboard" }, { prompt: "select_account" });
}
