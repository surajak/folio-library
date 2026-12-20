import type { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    // Roles are per library, so they are resolved per request in lib/session.ts, not stored in the token.
    user: { id: string } & DefaultSession["user"];
  }
}

// Augment the module that actually declares JWT (next-auth/jwt only re-exports it),
// so the jwt/session callbacks in src/auth.ts see the claims as strings.
declare module "@auth/core/jwt" {
  // The two claims auth.ts stores in the JWT: who signed in and through which provider.
  interface JWT {
    uid?: string;
    provider?: string;
  }
}
