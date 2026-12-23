# Library Google OAuth and Invitation Onboarding Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace demo-only login with mode-gated Google OAuth, bootstrap one first admin, and onboard every later user through admin-created, single-use invitations.

**Architecture:** A single `FOLIO_MODE` switch selects an unchanged demo path or a production path. Production creates one empty library at build time, grants `admin` on verified Google sign-in to `INITIAL_ADMIN_EMAIL`, and grants all other memberships only when a matching invitation is claimed during that same sign-in. A new `invitations` table carries library, role, expiry and lifecycle state; an additive migration leaves existing data untouched.

**Tech Stack:** Next.js 16 App Router and Server Actions, Auth.js v5 (`next-auth` beta), Drizzle ORM, Postgres via postgres.js in production and PGlite in tests, Vitest, typed four-language i18n dictionaries.

**Spec:** `docs/superpowers/specs/2026-12-20-library-auth-onboarding-design.md`

## Global Constraints

- `FOLIO_MODE` is `demo` or `production`; unset defaults to `demo`.
- Production required env: `DATABASE_URL`, `AUTH_SECRET`, `CRON_SECRET`, `LIBRARY_NAME`, `LIBRARY_CODE`, `INITIAL_ADMIN_EMAIL`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`. Missing any fails the build.
- Invitation expiry is exactly seven days from creation.
- Roles are exactly `admin`, `librarian`, `member`; `users:manage` and `settings:manage` are admin-only.
- Initial library uses `LIBRARY_NAME` and `LIBRARY_CODE`; slug derives from `src/lib/actions/library.ts:78`; all other columns use `libraries` defaults (14 days, 5 loans, 2 renewals, 3 hold-pickup days, 25 cents/day, 0 grace days, 1000 max cents, 2000 lost fee, 500 block, USD).
- Config values apply only when the initial library is created; never overwrite later settings.
- Email matching normalizes to lowercase and trimmed. Dot and plus variants do not match.
- `INITIAL_ADMIN_EMAIL` wins over invitations; bootstrap grants only the default-library `admin` membership.
- No invitation email, no self-signup, no domain allowlist, no signed links, no demo changes.
- Additive migration only: no drops, no data rewrites, no truncation in production.
- Tests run with `npm test`; checks are `npm run typecheck`, `npm run lint`, `npm run build`.
- Commit with `git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit ...`; the repo has no configured identity.

## Review Focus

- Unverified Google email: sign-in must grant nothing, not even a bootstrap admin. Test in Task 6 (`rejects unverified email before onboarding`).
- Expired invite at claim: must not be consumed and must not create a membership. Test in Task 3 (`does not claim an expired invite`).
- Concurrent first-admin sign-ins: at most one admin in the default library. Test in Task 3 (`only one concurrent bootstrap grant succeeds`).
- Invite for an email already a member: must be rejected, never a role change or privilege escalation. Test in Task 3 (`refuses invite for an existing member`).
- Production reset and Add person: must be impossible even when called directly. Test in Task 7 (`throws for demo-only actions in production`).

---

### Task 1: Mode and configuration gate

**Files:**
- Create: `src/lib/mode.ts`
- Modify: `.env.example`, `README.md`
- Test: `tests/mode.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `MODE: "demo" | "production"`, `isProduction: boolean`, `isDemoMode: boolean`, `productionConfig(env?: NodeJS.ProcessEnv): ProductionConfig`, `assertDemoOnly(feature: string, mode?: "demo" | "production"): void`. `ProductionConfig` fields: `databaseUrl`, `authSecret`, `cronSecret`, `libraryName`, `libraryCode`, `initialAdminEmail`, `googleId`, `googleSecret`, all `string`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/mode.test.ts
import { describe, expect, it } from "vitest";
import { assertDemoOnly, productionConfig } from "@/lib/mode";

const full = {
  DATABASE_URL: "postgres://db", AUTH_SECRET: "secret", CRON_SECRET: "cron",
  LIBRARY_NAME: "Main Library", LIBRARY_CODE: "MAIN",
  INITIAL_ADMIN_EMAIL: "admin@example.com",
  AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "secret",
};
const keys = ["DATABASE_URL", "AUTH_SECRET", "CRON_SECRET", "LIBRARY_NAME", "LIBRARY_CODE", "INITIAL_ADMIN_EMAIL", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"] as const;

describe("mode and configuration", () => {
  it("defaults to demo and allows demo-only actions", () => {
    expect(productionConfig({ ...full, FOLIO_MODE: undefined })).toBeDefined();
    expect(() => assertDemoOnly("addPerson", "demo")).not.toThrow();
  });
  it("names every missing production variable", () => {
    for (const key of keys) {
      const env = { ...full }; delete env[key];
      expect(() => productionConfig({ ...env, FOLIO_MODE: "production" })).toThrow(key);
    }
  });
  it("throws for demo-only actions in production", () => {
    expect(() => assertDemoOnly("resetDemoData", "production")).toThrow("resetDemoData");
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/mode.test.ts`
Expected: FAIL, cannot resolve `@/lib/mode`.

- [ ] **Step 3: Implement `src/lib/mode.ts`**

Define `MODE` from `process.env.FOLIO_MODE === "production" ? "production" : "demo"`. `productionConfig` reads the eight env keys and throws one `Error` listing all missing names. `assertDemoOnly` throws when its mode argument is `production`. No other file reads `FOLIO_MODE` directly.

- [ ] **Step 4: Run the test again**

Run: `npx vitest run tests/mode.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Document the switch and variables**

Add `FOLIO_MODE`, `LIBRARY_NAME`, `LIBRARY_CODE`, `INITIAL_ADMIN_EMAIL`, `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET` to `.env.example` and the production deploy section of `README.md`, using the exact names and purposes from the spec. State that `demo` is the default and that production fails the build on missing values.

- [ ] **Step 6: Commit**

```bash
git add src/lib/mode.ts tests/mode.test.ts .env.example README.md
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add mode and production configuration gate"
```

---

### Task 2: Invitations table and additive migration

**Files:**
- Modify: `src/lib/db/schema.ts`, `drizzle/meta/_journal.json`, `tests/migrations.test.ts`
- Create: `drizzle/0005_invitations.sql`

**Interfaces:**
- Consumes: `role` enum and `timestamps` from `src/lib/db/schema.ts`.
- Produces: `invitations` table and `invitationStatus` enum; exported types `Invitation` and `InvitationStatus = "active" | "claimed" | "revoked"`.

- [ ] **Step 1: Write the failing migration test**

Append to `tests/migrations.test.ts`:

```ts
it("adds invitations without changing existing rows", async () => {
  const db = new PGlite();
  for (const file of files) await run(db, file);
  const before = (await db.query<{ n: number }>(`select count(*)::int as n from libraries`)).rows;
  const cols = (await db.query<{ column_name: string }>(
    `select column_name from information_schema.columns where table_name = 'invitations' order by column_name`)).rows;
  expect(cols.map((c) => c.column_name)).toEqual(expect.arrayContaining([
    "id", "library_id", "email", "role", "status", "expires_at",
    "created_by", "claimed_by", "claimed_at", "created_at", "updated_at",
  ]));
  expect((await db.query(`select status from invitations`)).rows).toEqual([]);
  expect((await db.query<{ n: number }>(`select count(*)::int as n from libraries`)).rows).toEqual(before);
  await db.close();
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/migrations.test.ts`
Expected: FAIL, no `invitations` table.

- [ ] **Step 3: Add the schema and migration**

In `src/lib/db/schema.ts`, create `invitationStatus = pgEnum("invitation_status", ["active", "claimed", "revoked"])` and table `invitations` with: `id` uuid default random; `libraryId` FK to `libraries` on delete cascade; `email` text not null; `role` using `roleEnum` default `member`; `status` using `invitationStatus` default `active`; `expiresAt` timestamp with timezone not null; `createdBy` FK to `users` on delete cascade; `claimedBy` FK to `users` on delete set null, nullable; `claimedAt` nullable; `timestamps`. Add unique index `invitations_active_library_email_idx` on `(libraryId, email)` where `status = "active"`, and index `invitations_email_idx` on `email`. Export `Invitation = typeof invitations.$inferSelect`.

Write `drizzle/0005_invitations.sql` with the equivalent additive `CREATE TYPE`, `CREATE TABLE`, partial unique index and email index, using `--> statement-breakpoint` between statements. Append journal entry `0005_invitations` to `drizzle/meta/_journal.json` following the existing entries exactly.

- [ ] **Step 4: Run the test again**

Run: `npx vitest run tests/migrations.test.ts`
Expected: PASS, including the existing migration tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/schema.ts drizzle/0005_invitations.sql drizzle/meta/_journal.json tests/migrations.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add invitations table via additive migration"
```

---

### Task 3: Invitation lifecycle and onboarding transactions

**Files:**
- Create: `src/lib/invitations.ts`, `tests/invitations.test.ts`

**Interfaces:**
- Consumes: `DB` from `src/lib/db/client`, `invitations`, `memberships`, `users`, `activity`, `libraries` from schema, `activityText` from `src/i18n/stored`, `Role` from schema.
- Produces: `normalizeEmail(email: string): string`; `createInvitation(db: DB, input: { libraryId: string; email: string; role: Role; createdBy: string }): Promise<Invitation>`; `revokeInvitation(db: DB, invitationId: string, libraryId: string): Promise<void>`; `listInvitations(db: DB, libraryId: string): Promise<InvitationView[]>` where `InvitationView` has `id`, `email`, `role`, `status: "active" | "claimed" | "expired" | "revoked"`, `expiresAt: Date`, `createdAt: Date`; `claimInvitations(db: DB, email: string): Promise<Array<{ libraryId: string; role: Role }>>`; `grantFirstAdmin(db: DB, libraryId: string, userId: string, email: string): Promise<boolean>`; `completeSignIn(db: DB, input: { email: string; userId: string; emailVerified: boolean }): Promise<void>`.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/invitations.test.ts
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { memberships, users } from "@/lib/db/schema";
import { claimInvitations, createInvitation, grantFirstAdmin, listInvitations, normalizeEmail, revokeInvitation } from "@/lib/invitations";

describe("invitations", () => {
  it("normalizes email and sets a seven-day expiry", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const invite = await createInvitation(db, { libraryId: lib.id, email: "  Reader@Example.COM ", role: "librarian", createdBy: admin.id });
    expect(invite.email).toBe("reader@example.com");
    expect(invite.expiresAt.getTime() - invite.createdAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  });
  it("refuses invite for an existing member", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const reader = await makeUser(db, lib.id, "member");
    await expect(createInvitation(db, { libraryId: lib.id, email: reader.email, role: "admin", createdBy: admin.id })).rejects.toThrow();
  });
  it("claims all invitations for an email with their own roles", async () => {
    const db = await createTestDb();
    const a = await makeLibrary(db); const b = await makeLibrary(db);
    const admin = await makeUser(db, a.id, "admin");
    await createInvitation(db, { libraryId: a.id, email: "r@example.com", role: "librarian", createdBy: admin.id });
    await createInvitation(db, { libraryId: b.id, email: "r@example.com", role: "member", createdBy: admin.id });
    const [reader] = await db.insert(users).values({ email: "r@example.com" }).returning();
    const claimed = await claimInvitations(db, reader.email);
    expect(claimed).toEqual(expect.arrayContaining([
      { libraryId: a.id, role: "librarian" }, { libraryId: b.id, role: "member" },
    ]));
    expect((await db.select().from(memberships).where(eq(memberships.userId, reader.id)))).toHaveLength(2);
  });
  it("does not claim an expired invite", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const invite = await createInvitation(db, { libraryId: lib.id, email: "late@example.com", role: "member", createdBy: admin.id });
    await db.execute(`update invitations set expires_at = now() - interval '1 day' where id = '${invite.id}'`);
    const [reader] = await db.insert(users).values({ email: "late@example.com" }).returning();
    expect(await claimInvitations(db, reader.email)).toEqual([]);
    expect((await listInvitations(db, lib.id)).find((i) => i.id === invite.id)?.status).toBe("expired");
  });
  it("revoke then reissue succeeds", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const admin = await makeUser(db, lib.id, "admin");
    const first = await createInvitation(db, { libraryId: lib.id, email: "again@example.com", role: "member", createdBy: admin.id });
    await revokeInvitation(db, first.id, lib.id);
    const second = await createInvitation(db, { libraryId: lib.id, email: "again@example.com", role: "member", createdBy: admin.id });
    expect(second.id).not.toBe(first.id);
  });
  it("only one concurrent bootstrap grant succeeds", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const one = await makeUser(db, lib.id, "member");
    const two = await makeUser(db, lib.id, "member");
    const results = await Promise.all([
      grantFirstAdmin(db, lib.id, one.id, one.email),
      grantFirstAdmin(db, lib.id, two.id, two.email),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect((await db.select().from(memberships).where(eq(memberships.role, "admin")))).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/invitations.test.ts`
Expected: FAIL, cannot resolve `@/lib/invitations`.

- [ ] **Step 3: Implement `normalizeEmail`, `createInvitation`, `revokeInvitation`, `listInvitations`**

`normalizeEmail` lowercases and trims. `createInvitation` normalizes, rejects when the email already has a membership in that library or an active invite there, inserts with `expiresAt = now + 7 days`, and writes an `activity` row with action `user.invite`. `revokeInvitation` scopes by both id and library, updates status only when not claimed, and writes `user.inviteRevoke`. `listInvitations` selects by library and maps `expiresAt < now()` to displayed status `expired` without writing. Use `activityText` message keys `activity.userInvite` and `activity.userInviteRevoke`.

- [ ] **Step 4: Implement `claimInvitations` and `grantFirstAdmin`**

`claimInvitations` runs one transaction: select active invites for the normalized email ordered by library id, lock each library row with `SELECT ... FOR UPDATE` in that order, recheck `status = "active"` and `expiresAt > now()`, conditionally update to `claimed` using `WHERE status = "active" RETURNING`, insert one membership per claimed invite with its own role, and write one `user.inviteClaim` activity row per claim. Return only the claimed `{ libraryId, role }` pairs. Re-check the membership uniqueness constraint before insert so a duplicate becomes a no-op rather than an error.

`grantFirstAdmin` runs one transaction that locks the library row, counts admins, returns `false` if any exist, inserts the `admin` membership, marks all active invites for that email `revoked` without granting their roles, and writes an audit row. Use the `SELECT ... FOR UPDATE` pattern already used in `src/lib/library.ts`.

- [ ] **Step 5: Implement `completeSignIn`**

If `emailVerified` is false, throw before any database write. Otherwise call `grantFirstAdmin` only when the normalized email equals `productionConfig().initialAdminEmail` and the default library has zero admins; if it did not grant, call `claimInvitations`. The bootstrap path takes precedence and grants no invite roles.

- [ ] **Step 6: Run the tests again**

Run: `npx vitest run tests/invitations.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 7: Commit**

```bash
git add src/lib/invitations.ts tests/invitations.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add invitation lifecycle and claim transactions"
```

---

### Task 4: Invitation validation and admin-only server actions

**Files:**
- Modify: `src/lib/validation.ts`
- Create: `src/lib/actions/invitations.ts`, `tests/invitation-validation.test.ts`

**Interfaces:**
- Consumes: `authorize` from `src/lib/session`, `createInvitation`, `revokeInvitation` from Task 3.
- Produces: `invitationInput` Zod schema; `createInvitationAction(input: z.input<typeof invitationInput>)`; `revokeInvitationAction(invitationId: string)`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/invitation-validation.test.ts
import { describe, expect, it } from "vitest";
import { invitationInput } from "@/lib/validation";

describe("invitation input", () => {
  it("normalizes email and accepts the three roles", () => {
    for (const role of ["member", "librarian", "admin"]) {
      expect(invitationInput.parse({ email: "  R@Example.com ", role })).toEqual({ email: "r@example.com", role });
    }
  });
  it("rejects an invalid email or role", () => {
    expect(() => invitationInput.parse({ email: "nope", role: "member" })).toThrow();
    expect(() => invitationInput.parse({ email: "r@example.com", role: "owner" })).toThrow();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/invitation-validation.test.ts`
Expected: FAIL, `invitationInput` not exported.

- [ ] **Step 3: Add validation and actions**

In `src/lib/validation.ts`, export `invitationInput = z.object({ email: z.string().trim().toLowerCase().email(issue("validation.email")), role: z.enum(["admin", "librarian", "member"]) })`, using the same `issue` helper as `personInput`.

In `src/lib/actions/invitations.ts`, use `"use server"`. `createInvitationAction` calls `authorize("users:manage")`, parses input, and calls `createInvitation` with `libraryId: admin.library.id` and `createdBy: admin.id`. `revokeInvitationAction` calls `authorize("users:manage")` and `revokeInvitation` with `admin.library.id`. Both use the existing `run(...)` wrapper and `revalidatePath("/invitations")`.

- [ ] **Step 4: Run the test and typecheck**

Run: `npx vitest run tests/invitation-validation.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/validation.ts src/lib/actions/invitations.ts tests/invitation-validation.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add invitation validation and admin-only actions"
```

---

### Task 5: Production library bootstrap and recovery script

**Files:**
- Create: `src/lib/bootstrap.ts`, `scripts/admin-grant.ts`, `tests/bootstrap.test.ts`
- Modify: `scripts/db-setup.ts`, `package.json`

**Interfaces:**
- Consumes: `productionConfig` from Task 1, `grantFirstAdmin` from Task 3, `defaultLibrary` from `src/lib/tenancy.ts`.
- Produces: `ensureInitialLibrary(db: DB, config: { libraryName: string; libraryCode: string }): Promise<Library | null>`; `recoverFirstAdmin(db: DB, email: string, configEmail: string): Promise<boolean>`.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/bootstrap.test.ts
import { describe, expect, it } from "vitest";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { ensureInitialLibrary, recoverFirstAdmin } from "@/lib/bootstrap";

describe("production bootstrap", () => {
  it("creates one empty library with deployed name and code", async () => {
    const db = await createTestDb();
    const lib = await ensureInitialLibrary(db, { libraryName: "Main Library", libraryCode: "MAIN" });
    expect(lib).toMatchObject({ name: "Main Library", code: "MAIN", slug: "main-library" });
    expect(lib?.loanDays).toBe(14);
    expect((await db.query(`select count(*)::int as n from users`)).rows[0]).toEqual({ n: 0 });
  });
  it("leaves an existing database completely unchanged", async () => {
    const db = await createTestDb();
    const existing = await makeLibrary(db);
    expect(await ensureInitialLibrary(db, { libraryName: "Other", libraryCode: "OTH" })).toBeNull();
    expect((await db.query(`select code from libraries`)).rows).toEqual([{ code: existing.code }]);
  });
  it("recovery refuses a mismatched email or an existing admin", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    await expect(recoverFirstAdmin(db, "wrong@example.com", "admin@example.com")).rejects.toThrow();
    await makeUser(db, lib.id, "admin");
    await expect(recoverFirstAdmin(db, "admin@example.com", "admin@example.com")).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/bootstrap.test.ts`
Expected: FAIL, cannot resolve `@/lib/bootstrap`.

- [ ] **Step 3: Implement `src/lib/bootstrap.ts`**

`ensureInitialLibrary` returns `null` when any library row exists; otherwise inserts one row with `name`, `code`, slug derived exactly as in `src/lib/actions/library.ts:78`, and no other values, so all column defaults apply. `recoverFirstAdmin` throws unless the normalized email equals `configEmail`, then calls `defaultLibrary` and `grantFirstAdmin` and throws when that returns `false`.

- [ ] **Step 4: Wire the build and recovery script**

In `scripts/db-setup.ts`, when `isProduction`, call `productionConfig()` before migrating and call `ensureInitialLibrary(db, config)` after migrating; do not call `seed` or `seedIfEmpty` in production. In demo mode keep current behaviour untouched. Create `scripts/admin-grant.ts` reading the email from `process.argv[2]`, using `productionConfig()`, calling `recoverFirstAdmin`, and printing a clear success or failure message. Add `"admin:grant": "tsx scripts/admin-grant.ts"` to `package.json`.

- [ ] **Step 5: Run tests, typecheck and build**

Run: `npx vitest run tests/bootstrap.test.ts && npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/lib/bootstrap.ts scripts/admin-grant.ts scripts/db-setup.ts package.json tests/bootstrap.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add production library bootstrap and admin recovery"
```

---

### Task 6: Google provider, JWT and session gate

**Files:**
- Modify: `src/auth.ts`, `src/lib/session.ts`, `src/types/next-auth.d.ts`, `src/lib/actions/auth.ts`
- Test: `tests/onboarding.test.ts`

**Interfaces:**
- Consumes: `MODE`, `productionConfig` from Task 1; `completeSignIn` from Task 3.
- Produces: `signInWithGoogleAction()` in `src/lib/actions/auth.ts`, and the `auth()` session shape already declared in `src/types/next-auth.d.ts`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/onboarding.test.ts
import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, makeLibrary, makeUser } from "./helpers/db";
import { memberships } from "@/lib/db/schema";
import { completeSignIn } from "@/lib/invitations";

describe("sign-in onboarding", () => {
  it("rejects unverified email before onboarding", async () => {
    const db = await createTestDb();
    await makeLibrary(db);
    await expect(completeSignIn(db, { email: "r@example.com", userId: "00000000-0000-0000-0000-000000000099", emailVerified: false })).rejects.toThrow();
    expect((await db.select().from(memberships))).toHaveLength(0);
  });
  it("does not treat a non-demo user as invalid when they have a membership", async () => {
    const db = await createTestDb();
    const lib = await makeLibrary(db);
    const user = await makeUser(db, lib.id, "member", "Real Reader");
    expect(user.isDemo).toBe(false);
    expect((await db.select().from(memberships).where(eq(memberships.userId, user.id)))).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/onboarding.test.ts`
Expected: FAIL on the unverified case before `completeSignIn` has its guard.

- [ ] **Step 3: Rewrite `src/auth.ts`**

Register `Credentials` `id: "demo"` only when `isDemoMode`, and `Google` only when `isProduction`. Set `pages.signIn = "/login"`, `trustHost: true`, secret from `productionConfig().authSecret` in production with the existing dev fallback in demo. In the `signIn` callback for Google, require `account?.provider === "google"` and `profile.email_verified === true`, then call `completeSignIn(await getDb(), { email: normalizeEmail(user.email), userId: user.id, emailVerified: true })`; return `false` on any failure. In the JWT callback, keep `token.uid` and `token.provider` and accept only the active provider for the current mode. Keep the session callback setting `session.user.id`.

- [ ] **Step 4: Update session and sign-in action**

In `src/lib/session.ts`, delete the `isDemo` check at line 44; keep the membership check at line 47 as the access gate. In `src/lib/actions/auth.ts`, keep `demoSignIn` for demo mode and add `signInWithGoogleAction()` that deletes the `LIBRARY_COOKIE` entry from `next/headers` cookies first, then calls `signIn("google", { redirectTo: "/dashboard" })`. Clearing the cookie makes `getCurrentUser()` fall back to the earliest-created claimed library after a multi-library claim.

- [ ] **Step 5: Run tests and typecheck**

Run: `npx vitest run tests/onboarding.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/auth.ts src/lib/session.ts src/types/next-auth.d.ts src/lib/actions/auth.ts tests/onboarding.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: switch auth to mode-gated Google sign-in"
```

---

### Task 7: No-access page and production guards

**Files:**
- Create: `src/app/no-access/page.tsx`, `tests/production-guards.test.ts`
- Modify: `src/app/login/page.tsx`, `src/app/login/login-card.tsx`, `src/lib/actions/misc.ts`, `src/lib/actions/library.ts`, `src/app/api/cron/daily/route.ts`, `src/app/(app)/members/page.tsx`, `src/app/(app)/members/member-tools.tsx`

**Interfaces:**
- Consumes: `assertDemoOnly`, `isDemoMode` from Task 1; `auth()` for the no-access email.
- Produces: `/no-access` page; no exported functions used by later tasks.

- [ ] **Step 1: Write the failing test**

```ts
// tests/production-guards.test.ts
import { describe, expect, it } from "vitest";
import { assertDemoOnly } from "@/lib/mode";

describe("demo-only actions", () => {
  it("throws for demo-only actions in production", () => {
    expect(() => assertDemoOnly("addPerson", "production")).toThrow("addPerson");
    expect(() => assertDemoOnly("resetDemoData", "production")).toThrow("resetDemoData");
    expect(() => assertDemoOnly("demoReset", "production")).toThrow("demoReset");
  });
  it("allows them in demo mode", () => {
    expect(() => assertDemoOnly("addPerson", "demo")).not.toThrow();
  });
});
```

- [ ] **Step 2: Run the test to verify it passes against Task 1**

Run: `npx vitest run tests/production-guards.test.ts`
Expected: PASS. If it fails, fix `assertDemoOnly` before continuing.

- [ ] **Step 3: Add the no-access page and login switch**

Create `src/app/no-access/page.tsx`: require a session with `auth()`, show the signed-in email, a message that an admin must invite them, a "Sign in again" hint for sessions that predate an invite, and a sign-out action. In `src/app/login/login-card.tsx`, render `LoginCard` role buttons only in demo mode and a "Continue with Google" button calling `signInWithGoogleAction()` in production. In `src/app/login/page.tsx`, skip the demo-note paragraph in production.

- [ ] **Step 4: Enforce production restrictions in actions and cron**

At the top of `addPerson` in `src/lib/actions/misc.ts` and `resetDemoData` in `src/lib/actions/library.ts`, call `assertDemoOnly("addPerson", MODE)` / `assertDemoOnly("resetDemoData", MODE)` before any authorization or database write. In `src/app/api/cron/daily/route.ts`, guard the reset block with `isDemoMode` as well as the existing flags. Keep hold expiry, reminders, email delivery and pruning outside that block.

- [ ] **Step 5: Remove Add person from production Members UI**

In `src/app/(app)/members/page.tsx`, render `AddPersonDialog` only when `isDemoMode` and `isAdmin`. In `src/app/(app)/members/member-tools.tsx`, keep the dialog component for demo mode. Do not remove `RoleSelect` or fine tools.

- [ ] **Step 6: Run tests and typecheck**

Run: `npx vitest run tests/production-guards.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/app/no-access/page.tsx src/app/login/page.tsx src/app/login/login-card.tsx src/lib/actions/misc.ts src/lib/actions/library.ts src/app/api/cron/daily/route.ts "src/app/(app)/members/page.tsx" "src/app/(app)/members/member-tools.tsx" tests/production-guards.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add no-access page and production action guards"
```

---

### Task 8: Invitations page, navigation and translations

**Files:**
- Create: `src/app/(app)/invitations/page.tsx`, `src/app/(app)/invitations/invitation-tools.tsx`
- Modify: `src/components/shell/nav.ts`, `src/i18n/messages/en.ts`, `src/i18n/messages/fr.ts`, `src/i18n/messages/es.ts`, `src/i18n/messages/it.ts`, `tests/i18n.test.ts`

**Interfaces:**
- Consumes: `listInvitations`, `normalizeEmail` from Task 3; `createInvitationAction`, `revokeInvitationAction` from Task 4; `requirePermissionPage` from `src/lib/session`.
- Produces: `/invitations` page, admin-only nav entry, and stable message keys.

- [ ] **Step 1: Write the failing i18n test**

Add to the `describe("translations")` block in `tests/i18n.test.ts`, using its existing `flatten` helper and `MESSAGES` import:

```ts
it("defines the invitation keys in English", () => {
  const keys = [
    "nav.invitations", "invitations.title", "invitations.email", "invitations.role",
    "invitations.status", "invitations.expires", "invitations.create", "invitations.revoke",
    "invitations.empty", "invitations.created", "invitations.revoked", "invitations.reissueHint",
    "activity.userInvite", "activity.userInviteRevoke", "activity.userInviteClaim",
    "errors.inviteExists", "errors.inviteNotFound",
  ];
  for (const key of keys) expect(Object.keys(en)).toContain(key);
});
```

The file's existing per-locale parity test then proves the same keys and placeholders exist in French, Spanish and Italian.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/i18n.test.ts`
Expected: FAIL, missing message keys.

- [ ] **Step 3: Add message keys**

Add the keys from Step 1 plus `activity.userInvite`, `activity.userInviteRevoke`, `activity.userInviteClaim` and `errors.inviteExists` / `errors.inviteNotFound` to all four dictionaries. Use the stored-message parameter names `member`, `email`, `role`, `library` for activity entries. Keep the same placeholders in every language.

- [ ] **Step 4: Add the Invitations page and nav entry**

Create `src/app/(app)/invitations/page.tsx`: `requirePermissionPage("users:manage")`, then `listInvitations(db, user.library.id)`, render a table of email, role, displayed status, expiry and a revoke control, plus a create form. Create `invitation-tools.tsx` as a client component calling the two actions from Task 4 with the existing `run`-result UI pattern from `member-tools.tsx`. Add `{ href: "/invitations", label: "nav.invitations", icon: "members", roles: ["admin"] }` to `NAV` in `src/components/shell/nav.ts`, after Members.

- [ ] **Step 5: Run full verification**

Run: `npm test && npm run typecheck && npm run lint`
Expected: all PASS.

- [ ] **Step 6: Commit**

```bash
git add "src/app/(app)/invitations/page.tsx" "src/app/(app)/invitations/invitation-tools.tsx" src/components/shell/nav.ts src/i18n/messages/en.ts src/i18n/messages/fr.ts src/i18n/messages/es.ts src/i18n/messages/it.ts tests/i18n.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add admin invitation management page"
```
