import NextAuth from "next-auth";
import Credentials from "next-auth/providers/credentials";
import Google from "next-auth/providers/google";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { users, type Role } from "@/lib/db/schema";
import { DEMO_LOGINS } from "@/lib/db/seed";
import { completeSignIn, normalizeEmail } from "@/lib/invitations";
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
      // `user.id` is always set for OAuth users; the check only narrows the union type.
      if (!user.id || !user.email || profile?.email_verified !== true) return false;
      try {
        // Grant the first admin or claim invitations; any failure blocks the sign-in.
        await completeSignIn(await getDb(), {
          email: normalizeEmail(user.email),
          userId: user.id,
          emailVerified: true,
        });
        return true;
      } catch (err) {
        console.error("Google sign-in onboarding failed:", err);
        return false;
      }
    },
    jwt({ token, user, account }) {
      if (user && account) {
        // Sign-in: store who it is and how they signed in.
        token.uid = user.id;
        token.provider = account.provider;
      }
      // Sessions from any other provider (e.g. the old GitHub sign-in, or the wrong mode's provider)
      // are no longer valid. The account itself is checked against the database on every request
      // in getCurrentUser().
      return token.uid && token.provider === ACTIVE_PROVIDER ? token : null;
    },
    session({ session, token }) {
      if (token.uid) session.user.id = token.uid;
      return session;
    },
  },
});
