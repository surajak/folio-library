import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { users, type Role } from "@/lib/db/schema";
import { DEMO_LOGINS } from "@/lib/db/seed";
import { completeSignIn, normalizeEmail } from "@/lib/invitations";
import { resolveSignInUser } from "@/lib/sign-in-user";
import { isDemoMode, isProduction, productionConfig } from "@/lib/mode";

/**
 * Alias for `isDemoMode` from src/lib/mode.ts, kept for the demo reset call sites
 * (settings page, cron route, reset action) until they move to the mode helpers.
 */
export const DEMO_MODE = isDemoMode;

/** Only the provider registered for the current mode can hold a valid session. */
const ACTIVE_PROVIDER = isProduction ? "google" : "demo";

export const { handlers, auth, signIn, signOut } = NextAuth({
  // Exactly one provider per mode: the pre-made demo accounts, or Google in production.
  // Sign-in is limited to them: no passwords, no sign-up.
  providers: isDemoMode
    ? [
        Credentials({
          id: "demo",
          name: "Demo account",
          credentials: { role: { label: "Role", type: "text" } },
          async authorize(credentials) {
            const email = DEMO_LOGINS[String(credentials?.role ?? "member") as Role];
            if (!email) return null;
            const db = await getDb();
            const user = await db.query.users.findFirst({ where: eq(users.email, email) });
            if (!user?.isDemo) return null;
            return { id: user.id, email: user.email, name: user.name, image: user.image };
          },
        }),
      ]
    : [
        Google({
          clientId: productionConfig().googleId,
          clientSecret: productionConfig().googleSecret,
        }),
      ],
  trustHost: true,
  secret: isProduction
    ? productionConfig().authSecret
    : process.env.AUTH_SECRET ??
      (process.env.NODE_ENV !== "production" ? "dev-only-insecure-secret-change-me-in-production" : undefined),
  session: { strategy: "jwt" },
  pages: { signIn: "/login" },
  callbacks: {
    async signIn({ user, account, profile }) {
      // Demo sign-in is untouched; only Google goes through onboarding.
      if (account?.provider !== "google") return true;
      // An unverified Google email grants nothing, not even the bootstrap admin.
      if (!user.email || profile?.email_verified !== true) return false;
      try {
        const db = await getDb();
        // Auth.js issues a fresh random id for every OAuth sign-in (no adapter), so the
        // database row resolved from the email is the only identity that counts.
        const userId = await resolveSignInUser(db, { email: user.email, name: user.name, image: user.image });
        // Uninvited verified users may sign in, but receive no database identity or access.
        if (!userId) return true;
        // Grant the first admin or claim invitations; any failure blocks the sign-in.
        await completeSignIn(db, {
          email: normalizeEmail(user.email),
          userId,
          emailVerified: true,
        });
        return true;
      } catch (err) {
        console.error("Google sign-in onboarding failed:", err);
        return false;
      }
    },
    async jwt({ token, user, account }) {
      if (user && account) {
        if (account.provider === "google") {
          // Sign-in: resolve the database user (Auth.js's id is random per sign-in) and
          // re-run onboarding. Both are idempotent, so this pass is a no-op when the
          // signIn callback above already did it; `token.uid` must be the database id,
          // because getCurrentUser() resolves the account by `users.id`.
          if (!user.email) return null;
          const db = await getDb();
          const userId = await resolveSignInUser(db, { email: user.email, name: user.name, image: user.image });
          if (userId) {
            await completeSignIn(db, {
              email: normalizeEmail(user.email),
              userId,
              emailVerified: true,
            });
            token.uid = userId;
          } else {
            delete token.uid;
          }
        } else {
          // Demo: authorize already returned the database row's id.
          token.uid = user.id;
        }
        token.provider = account.provider;
      }
      // Sessions from any other provider (e.g. the old GitHub sign-in, or the wrong mode's provider)
      // are no longer valid. Users without a database identity get a session but no access;
      // getCurrentUser() still requires a real users row and library membership.
      return token.provider === ACTIVE_PROVIDER ? token : null;
    },
    session({ session, token }) {
      if (token.uid) session.user.id = token.uid;
      return session;
    },
  },
});
