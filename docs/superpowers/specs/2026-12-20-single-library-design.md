# Single-library Folio, isolated demo

Date: 2026-12-20
Status: approved 2026-12-20, including the destructive step 3 deletion, which the human partner confirmed explicitly. Supersedes the multi-library assumptions in `2026-12-20-library-auth-onboarding-design.md`.
Builds on: branch `feature/google-auth`, PR #1, commits through `56616c0`

## Intent and why

Folio serves exactly one real library. The multi-tenant architecture was built to imagine selling to many organisations; that is not the deployment. Keeping it means every query, every permission check and every page carries a `libraryId` that can only ever hold one value, and the demo's two-branch showcase is the only thing that still exercises it.

The demo stays available, but as a separate deployment with its own database and credentials, and as code that production cannot reach. The goal is one simple production library system plus an independently maintainable demo environment.

## Goals

- Production is single-library: no library switching, no active-library cookie, no multi-library memberships, no multi-library invitation claiming.
- Demo runs as a separate deployment with its own database and credentials.
- Production never reads or writes demo data and never accepts demo authentication.
- Demo never reads production data, credentials or services.
- Demo reset and seeding are impossible to execute in production.
- Demo changes are confined to demo code and require no change to production business logic.
- Preserve Google OAuth, the admin/librarian/member roles, first-admin bootstrap, admin-controlled invitations, audit logging and all circulation behaviour.
- Preserve existing production data and migrations safely.
- Take the smallest safe migration path.

## Non-goals and anti-goals

- No provision for a second library, ever. Do not keep a dormant tenant column "just in case".
- No account suspension or deactivation UI.
- No new configuration mechanism for library rules; the existing settings row stays the source.
- No rewriting or reordering of migrations `0000` through `0005`.
- Anti-goals, any of which would make this a failure: production reaching demo data or demo sign-in; demo reaching production credentials; demo seed or reset reachable from a production deployment; a migration that loses loans, fines, audit history or user roles.

## Constraints

- Migrations `0000`–`0005` are already applied to the demo database. They are history and must not change.
- No production data exists yet, and the demo database resets nightly. A destructive migration is affordable now and will not be later.
- Auth.js v5, Drizzle, Next.js 16 App Router, Postgres via postgres.js in production and PGlite in local and test runs.
- `libraries.code` is the barcode prefix, so a single library has one fixed prefix.
- The role enum stays `admin | librarian | member`.
- `FOLIO_MODE` is the only mode switch and is already built and tested.
- The tenancy surface is large: 42 files reference `libraryId` or `library_id`, roughly 400 reference lines, 17 scoped functions in `src/lib/library.ts` and 9 in `src/lib/stats.ts`.

## Approaches considered and decided

### 1. Shape of the demo

- Demo becomes single-library too, in one codebase. **Chosen.**
- Demo keeps two libraries in a separate branch or repo. Rejected: two codebases drift and every production fix must be ported by hand.
- Demo keeps two libraries behind a mode gate in the same codebase. Rejected: `library_id` stays in production schema and business logic, which is what this design removes.

### 2. Schema destructiveness

- Drop tenancy properly and keep `libraries` as a single-row settings table. **Chosen.**
- Keep the columns and remove only the behaviour. Rejected: leaves roughly 400 lines of dead schema.
- Drop `libraries` too and move rules to env or a new settings table. Rejected: deletes the Library settings page and invents a second config mechanism.

### 3. Access gate once `memberships` is gone

- Nullable `users.role`; null means no access. **Chosen.**
- Nullable `role` plus a `status` column. Rejected: suspension was not requested.
- Keep a single-library `memberships` table. Rejected: it is the table being removed and keeps a join in every query.

### 4. Where demo code lives

- Move demo-only code into its own directory, gated by `FOLIO_MODE`. **Chosen.**
- Leave demo interleaved with shared code. Rejected: isolation stays a convention instead of a visible boundary.
- Remove demo from this branch and deploy from a dedicated branch. Rejected: drift.

## Design

### Schema

- `users` gains a nullable `role` column using the existing `role` enum. Null means the account has not been activated and cannot enter the app.
- `memberships` is dropped, along with `memberships_library_user_idx` and `memberships_user_idx`.
- `library_id` and its foreign keys and indexes are dropped from `books`, `loans`, `holds`, `fines`, `notifications`, `activity` and `invitations`.
- `invitations_active_library_email_idx` is replaced by a unique index on `invitations.email` where `status = 'active'`. One active invitation per address.
- `copies` and `reviews` are unchanged; they never had `library_id`.
- `libraries` survives as exactly one row holding `name`, `code`, `slug`, `tagline`, the loan and fine rules and `currency`. It is settings, not tenancy. Delete every row except the earliest-created one, breaking ties on `created_at` then `id`, so the retained row is deterministic.
- `users.is_demo` stays. It no longer gates access, but reminder email delivery suppresses demo addresses with it, and removing it would start emailing sample accounts.

### Session and access

- `src/lib/tenancy.ts` loses `LIBRARY_COOKIE`. `defaultLibrary` becomes the single settings accessor and is renamed to reflect that it returns the one row.
- `CurrentUser` loses `libraries`. It keeps `library` (the settings row) and gains nothing; `role` now comes from `users.role`.
- `getCurrentUser()` resolves the session, loads the user row, and requires a non-null `role`. No cookie, no membership join, no library resolution.
- `requireUser()` keeps its two outcomes: signed out goes to `/login`, signed in without a role goes to `/no-access`.
- `authorize()` and `can()` keep their signatures; only the source of the role changes.

### Business logic

- The 17 functions in `src/lib/library.ts` lose their `libraryId` parameter and their library filters. The cross-tenant "not found" guards disappear with the concept. `borrowBook`, `returnLoan` and the rest keep their row locking; `addCopies` locks the single settings row instead of a library row so barcode sequencing stays safe.
- The 9 functions in `src/lib/stats.ts` lose their `libraryId` parameter.
- `src/lib/reminders.ts` drops its per-library loop and processes the one library.
- `src/lib/public-catalog.ts` loses `listPublicLibraries` and `resolvePublicLibrary`; the catalogue page loses its library chooser. `/catalog` and `/catalog/[id]` keep their routes.
- `src/lib/ai.ts` builds its prompt from the single settings row.
- Every page, server action and API route that reads `user.library.id` for scoping simply stops passing it. Roughly 30 files, mechanically.

### Invitations and bootstrap

- `createInvitation(db, { email, role, createdBy, subjectUserId })` — no library.
- `listInvitations(db)` — no library argument.
- `claimInvitations(db, email)` — claims the one active invitation for that address and sets `users.role` to the invited role. The cross-library loop, the library-id lock ordering and the multi-claim return value all disappear.
- `grantFirstAdmin(db, userId, email)` — sets `users.role = 'admin'` when the role is null and no admin exists, and revokes that address's active invitations. The zero-admin check stays inside the transaction lock.
- `completeSignIn` keeps its shape: unverified email is rejected, bootstrap wins over an invitation, otherwise claim.
- The Invitations page and its actions lose the current-library scope.

### Demo isolation

Demo-only code moves under `src/demo/`:

- `src/demo/users.ts` — demo user list and role-to-account mapping.
- `src/demo/seed.ts` — sample data, now one richer library instead of two.
- `src/demo/reset.ts` — the reset action and the nightly reset body.
- `src/demo/person.ts` — the `addPerson` desk workflow, which creates an active member directly.
- `src/demo/login.tsx` — the one-click role buttons.

Production business logic imports none of it. Exactly three places outside `src/demo/` may reference it, and they are the whole seam:

1. `src/auth.ts` registers the demo Credentials provider only when `FOLIO_MODE=demo`.
2. `scripts/db-setup.ts` calls the demo seed only when `FOLIO_MODE=demo`.
3. `src/app/api/cron/daily/route.ts` calls the demo reset only when `FOLIO_MODE=demo`.

`src/lib/mode.ts` keeps owning the gate and the production env validation. Production still fails its build without `LIBRARY_NAME`, `LIBRARY_CODE` and `INITIAL_ADMIN_EMAIL`, and still creates the single library row from them at first boot only.

### What is removed

- `LIBRARY_COOKIE`, `switchLibrary`, the LibrarySwitcher component and its `multiLibrary` props.
- `createLibrary` and the "new library" entry in settings.
- `CurrentUser.libraries` and `loadMemberships`.
- The `memberships` table, every `library_id` column, foreign key and index except those on `libraries` itself.
- The catalogue library chooser.
- Per-library notification labels and the notification-driven library switch.
- Multi-library tests: the isolation block, cross-library borrow/hold/return/renew rejection cases, and the multi-library claim case.

### What must remain

- The `libraries` row as settings, the Library settings page and `updateLibrarySettings`.
- The role enum, the `PERMISSIONS` map and every `can()` call site.
- Google OAuth, first-admin bootstrap, admin invitations, audit logging, `/no-access`.
- All circulation behaviour: borrowing, returns, barcode check-in, renewals, lost items, holds and the queue, fines.
- `FOLIO_MODE` as the single seam into `src/demo/`.
- Cron reminder generation, hold expiry, email delivery and pruning.
- Migrations `0000`–`0005`, untouched.

### Smallest safe migration path

One new migration, `0006_single_library.sql`, ordered so nothing is lost before it is copied:

1. Add nullable `users.role`.
2. Backfill `users.role` from that user's memberships, preferring `admin`, then `librarian`, then `member`. That precedence is definitive: a user who was an admin in one library and a member in another becomes an admin. A user with no membership keeps null.
3. Delete rows belonging to libraries that are not the retained one, from every table that still carries `library_id`: activity, notifications, fines, holds, loans, books and invitations. `copies` and `reviews` go with their books. This is deliberate data loss and is justified below.
4. Drop the `memberships` table and its two indexes.
5. Drop each `library_id` column with its foreign key and index, one table at a time, starting with `invitations`.
6. Drop `invitations_active_library_email_idx` and create the unique-on-email active index. No invitation rows need preserving: the feature shipped in PR #1 and has never been deployed, so no database contains invitations.
7. Delete all `libraries` rows except the retained one from step 1's tie-break.

Step 3 is safe only because of a fact about the current state, and the plan must not be executed if that fact stops being true. No production data exists: PR #1 is unmerged and undeployed. The only database holding more than one library is the demo, and its contents are replaced wholesale by the nightly reset. Deleting the second library's books, copies, loans, holds, fines and history therefore destroys sample data only. The demo becomes one richer library because its seed is rewritten to produce one, not because two catalogues are merged — merging would risk duplicate titles and colliding barcodes.

If a real deployment with real loans and fines ever exists before this work lands, stop and re-plan: that data must be reassigned to the retained library, not deleted.

Safety rules:

- Never edit `0000`–`0005`.
- Take a database backup before applying, and rehearse on a copy of the demo database first. The demo data is disposable, but the rehearsal proves the backfill and the drop order.
- The migration test must run `0006` over data in the current shape and assert that users, roles, loans, fines, holds, reviews and activity all survive with their relationships intact.
- Because no production data exists, this is the cheapest moment to take the destruction. After the first real deployment it is no longer cheap.

### Tests

- `tests/library.test.ts`: replace the isolation block with single-library assertions; keep every circulation, fines and holds case.
- `tests/invitations.test.ts`: replace the multi-library claim case with a single claim that sets `users.role`; add rejection of a second active invitation for the same email.
- `tests/bootstrap.test.ts`: assert one settings row is created and an existing row is left untouched.
- `tests/migrations.test.ts`: add the `0006` upgrade-over-existing-data case described above.
- New: a test that a signed-in user with a null role gets no access and lands on `/no-access`.
- `tests/mode.test.ts`, `tests/money.test.ts`, `tests/permissions-csv.test.ts` and `tests/i18n.test.ts` are unaffected.

### Notes and accepted consequences

- Deploy is atomic. `vercel-build` runs `scripts/db-setup.ts`, which applies migrations, before `next build`, so new code never runs against the old schema and old code never runs against the new one. There is no dual-version window to support and no rollback path that survives the destructive step; the backup taken before applying is the rollback.
- The public catalogue keeps both of its existing routes. `/catalog` lists the single library without a chooser, and `/catalog/[id]` is a book route, not a library route. No library-slug route exists today, so none is removed and no redirect is needed.
- The barcode prefix becomes fixed. Re-numbering later is a manual edit.
- The demo shows one richer sample library rather than two branches. Its two-library story is gone by decision.
- `libraries.slug` survives because catalogue links use it, even though there is only ever one row.
- "Invited but not yet claimed" and "row created but never activated" are both a null role. That is accepted; distinguishing them is not required.

## What is left to the builder

- Exact SQL for the `0006` backfill and drop ordering, and whether to drop or keep `tagline`.
- File and export names inside `src/demo/`, following the existing module style.
- Whether the settings accessor is renamed or kept as `defaultLibrary`, provided no cookie remains.
- Test file names and fixtures for the new cases, following the existing Vitest helpers.
- Removal of now-unused i18n keys, provided the four-language parity test still passes.
