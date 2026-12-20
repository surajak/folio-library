# Google OAuth, first-admin bootstrap and member invitations

Date: 2026-12-20
Status: approved design, not implemented

## Intent and why

Folio Library currently ships as a public demo with one-click role logins. The goal is to run it as a real library deployment: staff and members sign in with their own Google identity, one verified address becomes the first admin, and every later user gains library access only through an admin-created invitation. Demo behaviour must stay available for local development and the public demo without ever leaking into production.

## Goals

- Replace demo-only login with Google OAuth in production.
- Bootstrap the first admin from `INITIAL_ADMIN_EMAIL` after verified Google sign-in.
- Give that admin an `admin` membership in the one default library.
- Require an admin-created invitation for every subsequent user.
- Bind invitations to a verified, exact matching Google email.
- Keep multi-library memberships and per-library roles unchanged.
- Add expiry, single-use protection, secure email matching and audit logging to invitations.
- Skip all demo users, libraries, books, loans, fines and memberships in production.
- Create exactly one empty default library from deployment configuration.
- Keep demo functionality isolated by explicit mode gates.
- Make demo reset impossible in production while keeping daily reminders and reservation cleanup.
- Preserve existing data and memberships across upgrades.

## Non-goals and anti-goals

- No self-service sign-up or domain allowlist. Invitation is the only membership path.
- No invitation email delivery. The admin communicates the invited address out of band; Resend stays for reminders.
- No signed invitation links or bearer tokens. Claim identity comes from the verified Google email.
- No changes to day-to-day demo behaviour, demo seed, or its nightly reset.
- No changes to circulation rules, fines, holds or the public catalogue.
- Failure mode to avoid: uninvited Google account gains any library access, or a production reset deletes real users.

## Current architecture and constraints

- Next.js 16 App Router, Server Components and Server Actions; no `middleware.ts`.
- Auth.js v5 (`next-auth@^5.0.0-beta.32`), JWT sessions, single Credentials provider `id: "demo"` (`src/auth.ts`).
- `src/auth.ts:37-46` drops any session whose provider is not `demo`.
- `src/lib/session.ts:44` rejects users where `isDemo` is false.
- Users have no global role. Roles live on `memberships.role` (`admin|librarian|member`), one row per `(library, user)` (`src/lib/db/schema.ts:75-89`).
- `getCurrentUser()` loads memberships, picks the library from cookie `folio-library` or the earliest-created library, and returns null when there is no membership (`src/lib/session.ts:37-60`).
- `PERMISSIONS` grants `users:manage` and `settings:manage` to admins only (`src/lib/permissions.ts`).
- `src/lib/actions/misc.ts:87-110` `addPerson` creates a user and immediately inserts a membership with the chosen role. Its own comment says only demo accounts can sign in.
- `src/lib/actions/library.ts:73-89` `createLibrary` derives a slug from the name and gives the creator an admin membership.
- `src/lib/db/seed.ts` seeds 9 demo users, 2 demo libraries (Central earliest), demo books, copies, ~205 loans, fines, holds, reviews and activity. `resetLibraryData()` truncates domain tables and deletes users where `is_demo` is false.
- `scripts/db-setup.ts` runs on Vercel via `vercel-build` (`tsx scripts/db-setup.ts && next build`), applies migrations, then seeds when empty. It already fails the build when `DATABASE_URL` is missing on Vercel.
- `src/app/api/cron/daily/route.ts` uses bearer `CRON_SECRET`; it generates reminders, expires holds, and resets demo data when `DEMO_MODE && DEMO_RESET !== "false"`.
- `src/lib/reminders.ts` sends mail through a small Resend `fetch` adapter only when configured.
- Email is optional; `email_verified` must be checked on the OAuth account.
- Vercel: Frankfurt (`fra1`), hosted Postgres (Neon) required; PGlite only for local and tests.
- Translations are typed dictionaries in `src/i18n/messages` for English, French, Spanish and Italian. Stored user-visible activity uses message keys plus parameters.

## Approaches considered

### Sign-in replacement

1. Add Google alongside the demo Credentials provider everywhere. Trades simplicity for a production demo-login bypass; rejected.
2. Mode-gated providers: Google only in production, demo Credentials only in demo, with the `isDemo` check and JWT provider filter updated to match. Chosen. It keeps the public demo intact and removes the production bypass.

### Membership onboarding

1. Reuse `addPerson` as the invite. Rejected: it grants membership at creation time, has no expiry, no consumed state, and no binding to a verified Google email.
2. Separate `invitations` model with admin-only create/revoke and claim at Google sign-in. Chosen. It preserves the existing per-library role model and gives invites their own lifecycle.
3. Auto-join any Google account to the default library. Rejected: violates uninvited-access rule.

### First library and first admin

1. Seed the existing demo libraries in production and claim one. Rejected: ships fake data and makes nightly reset dangerous.
2. Production bootstrap that creates one empty library from env config, then grants admin on verified sign-in. Chosen.
3. Manual database setup by an operator. Rejected: not reproducible on Vercel builds.

### Mode configuration

1. One `FOLIO_MODE=demo|production` switch with production build guards. Chosen.
2. Several independent flags such as `DEMO_MODE`, `ENABLE_GOOGLE`, `SKIP_SEED`. Rejected: combinations can produce insecure states.

## Decisions

### Modes and configuration

- One `FOLIO_MODE` value: `demo` or `production`. Unset defaults to `demo` for local work.
- `demo` keeps the existing one-click login, demo seed, reset button and cron reset.
- `production` requires `DATABASE_URL`, `AUTH_SECRET`, `CRON_SECRET`, `LIBRARY_NAME`, `LIBRARY_CODE`, `INITIAL_ADMIN_EMAIL`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`. Missing required values fail the Vercel build, following the existing `DATABASE_URL` guard.
- Auth.js `Google` reads `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`; callback path is `/api/auth/callback/google`.
- `LIBRARY_NAME` and `LIBRARY_CODE` are applied only when the initial library is created. Later deploys never overwrite library settings or admin changes.

### Production bootstrap

- After migrations, `scripts/db-setup.ts` creates one library only when the `libraries` table has zero rows.
- Values: `name` and `code` from env; `slug` from the same derivation as `createLibrary` (`src/lib/actions/library.ts:78`); `tagline` empty; every circulation and financial column left at its `libraries` table default.
- No users, memberships, books, copies, loans, holds, fines, reviews, notifications or activity rows are created in production.
- Existing database detection is based on the presence of any library row. Any existing row means the bootstrap creates nothing and changes nothing, so upgrades preserve data and memberships.
- Bootstrap is idempotent and safe to re-run after a partial failure.

### Authentication and session

- `src/auth.ts` registers exactly one provider per mode: `Credentials` `id: "demo"` in demo, `Google` in production.
- JWT callback keeps `token.uid` and `token.provider`, and accepts only the active provider for that mode.
- Google sign-in requires `email_verified === true`. Unverified accounts are rejected.
- Email matching uses lowercase and trim on both invite creation and claim. Dot and plus-address variants are not treated as equivalent.
- `getCurrentUser()` drops the `isDemo` requirement and instead requires a membership, which it already checks. Signed-in users without a membership get a dedicated no-access page showing their email and a "sign in again" hint for stale sessions.
- `INITIAL_ADMIN_EMAIL` takes precedence over any invitation for the same address. On bootstrap, all active invites for that address are marked `revoked` with a system audit entry; no invite roles are granted. Only the `admin` membership in the default library is created. This is my call: the bootstrap address does not need invites, and silently granting unrelated branch roles would be surprising.

### First admin

- During Google sign-in, when the verified email equals `INITIAL_ADMIN_EMAIL` and the default library has zero admins, create an `admin` membership for that user and consume any active invites for that email.
- The default library is the earliest-created library, as in `src/lib/tenancy.ts:8`.
- The grant is conditional on zero admins inside a transaction that locks the default library row with `SELECT ... FOR UPDATE`, the same locking pattern used by circulation rules in `src/lib/library.ts`. The admin check and membership insert happen inside that lock, so concurrent first logins cannot create a second admin. A retry after partial failure succeeds. This locking choice is my call.
- Bootstrap is one-time. If the default library already has an admin, `INITIAL_ADMIN_EMAIL` gains nothing on sign-in and the recovery script refuses. An existing admin changes roles through the audited Members control. This follows the decision to preserve data and memberships on upgrade.
- Recovery tool: `npm run admin:grant <email>`, a server-side script that grants `admin` only when the default library has zero admins and the email matches `INITIAL_ADMIN_EMAIL`. It cannot run from the web UI or create a second admin.

### Invitations model

- New `invitations` table, added by an additive-only migration. No existing table or column is dropped or rewritten.
- Columns: `id` uuid, `library_id` FK to libraries (cascade), `email` normalized text, `role` from the existing `role` enum, `status` (`active|claimed|expired|revoked`), `expires_at`, `created_by` FK to users, `claimed_by` FK to users nullable, `claimed_at` nullable, timestamps.
- Partial unique index on `(library_id, email)` where status is `active`; index on `email` for claim lookup.
- Seven-day expiry from creation. Stored status values are active, claimed and revoked; `expired` is a displayed state computed from `expires_at < now()` while stored status stays `active`. Claim checks expiry before consuming. No cron job rewrites status.
- An expired-but-still-active invite can be revoked and then reissued; revoke is allowed on any invite that is not already claimed. This is my call, so the partial unique index on active invites can never block reissue.
- Claim is single-use: consume and membership insert happen in one transaction.
- Revoke is required before reissuing to the same email and library. "Replace" means revoke then create.
- Creating an invite is blocked when the email already has a membership in that library or an active invite there. Role changes continue through `setUserRole` (`src/lib/actions/misc.ts:56`).

### Invitation management UI and actions

- New admin-only Invitations page, linked in the nav for admins only.
- Create form: email and role; library is always the current cookie-selected library, with no picker.
- List: active, claimed, expired and revoked invites for the current library only, with email, role, library, expiry and status. An admin switches libraries to see that library's invites. This is my call: `users:manage` is checked against the current library only, so showing all libraries would leak invites from libraries where the admin has no role.
- Actions: create, revoke, list. Only `users:manage` (admin) may call them; the server actions enforce this, not just the UI.
- Invite creation creates a non-demo user row if one does not exist, so audit has a subject ID. It does not create a membership.

### Claim flow

- Claim runs during Google sign-in, not during page reads.
- Matching active invites for the verified email are all claimed in one transaction. Each invite already carries its library and role, so one sign-in can grant memberships in several libraries with different roles.
- Each claim inserts one membership using that invite's role, marks the invite claimed with the claiming user and time, and leaves other memberships untouched.
- After multiple claims, the library cookie points at the earliest-created claimed library.
- A signed-in user with no membership and no active invite sees the no-access page. A stale session that predates an invite can sign in again to claim.

### Production restrictions

- Production Members has no Add person control. `addPerson` throws in production when called from any path, enforced in the server action.
- Invitations are the only membership-granting mechanism in production.
- Demo seed is skipped in production; `resetDemoData` and the cron reset branch throw or no-op in production.
- Daily cron keeps bearer `CRON_SECRET` protection, reminder generation and expired-hold cleanup in both modes.
- Demo mode is unchanged: one-click login, demo seed and demo reset still work.

### Audit, translations and tests

- Add `activity` actions for invite create, claim and revoke, using the stored message-key pattern so each of the four languages renders them.
- Tests cover: invite create/revoke/claim lifecycle, seven-day expiry, duplicate and existing-member rejection, multi-library claim, unverified email rejection, uninvited access denial, first-admin bootstrap idempotency and concurrent claims, recovery script guards, mode gates, blocked production reset and `addPerson`, preserved data on upgrade, and the additive migration.

### Files expected to change

- `src/auth.ts`, `src/lib/session.ts`, `src/types/next-auth.d.ts`
- `src/lib/db/schema.ts`, new `drizzle/0005_invitations.sql`
- `src/lib/db/seed.ts`, `scripts/db-setup.ts`, new `scripts/admin-grant.ts`, `package.json`, `.env.example`, `README.md`
- `src/lib/actions/auth.ts`, `src/lib/actions/invitations.ts` (new), `src/lib/actions/misc.ts`, `src/lib/actions/library.ts`
- `src/app/login/*`, `src/app/(app)/invitations/*` (new), `src/app/(app)/members/*`, `src/components/shell/nav.ts`, `src/app/api/cron/daily/route.ts`
- `src/i18n/messages/*`, `src/lib/validation.ts`, `tests/*`

## What is left to the builder

- Exact column names, index definitions and Zod input schemas, following the existing schema and validation style.
- Exact activity action keys and translated strings, following the four-language message pattern.
- Page and component layout for the Invitations page, following existing Members page patterns.
- Test file names and fixtures, following the existing Vitest database helpers.
- The precise placement of the mode guard helper shared by actions, cron and build setup.
