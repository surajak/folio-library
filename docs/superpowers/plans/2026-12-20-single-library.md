# Single-Library Folio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Collapse Folio to a single-library production application and move all demo code behind one mode-gated seam.

**Architecture:** Roles move from the `memberships` junction onto a nullable `users.role`, where null means no access. Library scoping is removed from schema, business logic and UI in that order, so every intermediate commit still compiles and passes. Demo-only code moves into `src/demo/`, reachable from production through exactly three gated call sites. Tenancy columns and tables are dropped last, by an additive-then-destructive migration that never edits `0000`–`0005`.

**Tech Stack:** Next.js 16 App Router and Server Actions, Auth.js v5, Drizzle ORM, Postgres via postgres.js in production and PGlite in tests, Vitest, typed four-language i18n dictionaries.

**Spec:** `docs/superpowers/specs/2026-12-20-single-library-design.md`

## Global Constraints

- Migrations `0000`–`0005` are history. Never edit, reorder or re-run them. All new SQL lands in `0006`.
- `users.role` uses the existing `role` enum (`admin | librarian | member`) and is nullable. Null means no access.
- `users.is_demo` stays. Reminder email suppression depends on it.
- `libraries` survives as exactly one settings row. Retained row is the earliest `created_at`, ties broken on `id`.
- Role backfill precedence is definitive: `admin`, then `librarian`, then `member`. A user with no membership keeps null.
- Migration `0006` deletes rows belonging to non-retained libraries. Confirmed safe because no production data exists and the demo database resets nightly. Stop and re-plan if real data appears.
- `FOLIO_MODE` is the only mode switch and stays the sole reader of that env var (`src/lib/mode.ts`).
- Production may reference `src/demo/` from exactly three places: `src/auth.ts`, `scripts/db-setup.ts`, `src/app/api/cron/daily/route.ts`.
- No provision for a second library. Do not keep a dormant tenant column.
- Keep Google OAuth, first-admin bootstrap, admin invitations, audit logging, and all circulation behaviour.
- Take a database backup and rehearse `0006` on a copy before applying. The backup is the only rollback.
- Tests run with `npm test`; checks are `npm run typecheck`, `npm run lint`, `npm run build`.
- Commit with `git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit ...`; the repo has no configured identity.

## Review Focus

- A user whose `users.role` is null completes Google sign-in: must reach no app page and must land on `/no-access`. Pinned in Task 2 (`a null role grants no access`).
- A user who was admin in one library and member in another is backfilled: must become `admin`, not `member`. Pinned in Task 1 (`backfill prefers the highest role`).
- `FOLIO_MODE=production` while demo seed or reset is invoked: must be impossible, not merely ignored. Pinned in Task 4 (`demo entry points refuse production`).
- A claimed invitation belongs to a user who already has a role: must not downgrade the role or create a second active invitation for the same email. Pinned in Task 6 (`claim respects an existing role`).
- Migration `0006` runs over a database with loans, fines, holds, reviews and activity: retained-library rows must survive with relationships intact, and only non-retained rows are deleted. Pinned in Task 8 (`0006 preserves retained data`).

---

### Task 1: Add `users.role` and backfill it

**Files:**
- Modify: `src/lib/db/schema.ts`, `drizzle/meta/_journal.json`, `tests/migrations.test.ts`
- Create: `drizzle/0006_single_library.sql`, `tests/helpers/single-library.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `users.role` column, typed as `Role | null`; `drizzle/0006_single_library.sql` containing the add-column and backfill steps only; `tests/helpers/single-library.ts` exporting `seedLegacyTenantData(db: PGlite): Promise<void>` for reuse by Tasks 7 and 8.

- [ ] **Step 1: Write the failing migration test**

Add to `tests/migrations.test.ts`, using the file's existing `files`, `run` and `PGlite` helpers:

```ts
it("backfills users.role from memberships", async () => {
  const db = new PGlite();
  for (const file of files) await run(db, file);
  // Seed one library, three users, and memberships with conflicting roles.
  // ...insert via the helper below...
  for (const file of files.slice(1)) await run(db, file);
  const roles = await one<{ email: string; role: string | null }>(
    `select u.email, m.role from users u left join memberships m on m.user_id = u.id order by u.email`);
  expect(roles.find((r) => r.email === "admin@test.local")?.role).toBe("admin");
  expect(roles.find((r) => r.email === "reader@test.local")?.role).toBe("member");
  expect(roles.find((r) => r.email === "unlinked@test.local")?.role).toBeNull();
  await db.close();
});
```

Put the inserts in `tests/helpers/single-library.ts` as `seedLegacyTenantData`, so Task 8 reuses them against the same data shape.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/migrations.test.ts`
Expected: FAIL, `users.role` column does not exist.

- [ ] **Step 3: Add the column and the backfill**

In `src/lib/db/schema.ts`, add `role: roleEnum("role")` (nullable, no default) to `users`. Write `drizzle/0006_single_library.sql` with the `ALTER TABLE users ADD COLUMN role`, then an `UPDATE ... FROM memberships` that backfills using the precedence `admin > librarian > member`, and append the journal entry following the existing entries exactly. Do not drop anything in this task.

- [ ] **Step 4: Run the test again**

Run: `npx vitest run tests/migrations.test.ts`
Expected: PASS, including the existing migration tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/schema.ts drizzle/0006_single_library.sql drizzle/meta/_journal.json tests/migrations.test.ts tests/helpers/single-library.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add users.role and backfill from memberships"
```

---

### Task 2: Read the role from `users` and gate on it

**Files:**
- Modify: `src/lib/session.ts`, `src/lib/permissions.ts`, `src/lib/db/schema.ts`
- Create: `tests/role-gate.test.ts`

**Interfaces:**
- Consumes: `users.role` from Task 1.
- Produces: `CurrentUser` with `role: Role` taken from `users.role` and `libraries` still present; `getCurrentUser(): Promise<CurrentUser | null>` returning null when `users.role` is null.

- [ ] **Step 1: Write the failing test**

```ts
// tests/role-gate.test.ts
it("a null role grants no access", () => {
  // Build a user row with role null, then assert getCurrentUser() returns null.
  // Build the same user with role "member", then assert it resolves.
});
it("roles come from the user row, not from memberships", () => {
  // A user with a membership row whose role differs from users.role must
  // resolve to users.role.
});
```

Assert against real database rows through `tests/helpers/db.ts`; do not mock `auth()`.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/role-gate.test.ts`
Expected: FAIL, role still resolved from memberships.

- [ ] **Step 3: Rewrite role resolution**

In `src/lib/session.ts`, stop reading `memberships` for the role: resolve the user row, require `role` to be non-null, and take `role` from `users.role`. Keep the `libraries` field populated for now so existing readers still compile; Task 3 removes it together with the switching UI. Keep `requireUser()` sending signed-out users to `/login` and role-less users to `/no-access`. Leave `authorize()` and `can()` signatures unchanged.

- [ ] **Step 4: Run the test and typecheck**

Run: `npx vitest run tests/role-gate.test.ts && npm run typecheck`
Expected: PASS, with no new type errors, because `libraries` is still present.

- [ ] **Step 5: Commit**

```bash
git add src/lib/session.ts src/lib/permissions.ts src/lib/db/schema.ts tests/role-gate.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: resolve role from the user row"
```

---

### Task 3: Remove the tenancy user experience

**Files:**
- Modify: `src/app/(app)/layout.tsx`, `src/app/(app)/settings/page.tsx`, `src/app/(app)/settings/settings-forms.tsx`, `src/app/catalog/page.tsx`, `src/components/shell/app-shell.tsx`, `src/components/shell/notifications-bell.tsx`, `src/lib/public-catalog.ts`, `src/i18n/messages/{en,fr,es,it}.ts`
- Delete: `src/components/shell/library-switcher.tsx`
- Modify: `src/lib/actions/library.ts`

**Interfaces:**
- Consumes: `CurrentUser` without `libraries` from Task 2.
- Produces: `getLibrarySettings(db): Promise<Library>` in a new `src/lib/settings.ts`, replacing `defaultLibrary`; no `LIBRARY_COOKIE` anywhere; no `switchLibrary` or `createLibrary` export.

- [ ] **Step 1: Write the failing test**

Add to `tests/role-gate.test.ts` or a new `tests/tenancy-removal.test.ts`: assert `src/lib/tenancy.ts` no longer exports `LIBRARY_COOKIE`, and that `src/lib/actions/library.ts` exports neither `switchLibrary` nor `createLibrary`. Read the modules rather than mocking.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/tenancy-removal.test.ts`
Expected: FAIL, the exports still exist.

- [ ] **Step 3: Delete the switching surface**

Create `src/lib/settings.ts` exporting `getLibrarySettings(db)` returning the single row, and delete `src/lib/tenancy.ts`. Remove the `libraries` field from `CurrentUser` in `src/lib/session.ts` and every reader of it. Remove `LIBRARY_COOKIE` writes from `src/lib/actions/auth.ts` and `src/lib/actions/library.ts`. Delete `switchLibrary`, `createLibrary` and `rememberLibrary`. Delete `library-switcher.tsx` and its uses in `app-shell.tsx`, including the `multiLibrary` and `currentLibraryId` props and the per-library notification label. Remove the catalogue library chooser and `listPublicLibraries` / `resolvePublicLibrary`, keeping `/catalog` and `/catalog/[id]`. Remove the "new library" entry from settings. Delete the now-unused i18n keys from all four dictionaries, keeping parity.

- [ ] **Step 4: Run the test, suite, typecheck and build**

Run: `npx vitest run tests/tenancy-removal.test.ts && npm test && npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: remove library switching and tenancy UI"
```

---

### Task 4: Isolate demo code behind one seam

**Files:**
- Create: `src/demo/users.ts`, `src/demo/seed.ts`, `src/demo/reset.ts`, `src/demo/person.ts`, `src/demo/login.tsx`
- Modify: `src/auth.ts`, `scripts/db-setup.ts`, `src/app/api/cron/daily/route.ts`, `src/lib/db/seed.ts`, `src/lib/actions/misc.ts`
- Delete: `src/lib/db/seed.ts` once its contents have moved

**Interfaces:**
- Consumes: `MODE` and `isDemoMode` from `src/lib/mode.ts`; `getLibrarySettings` from Task 3.
- Produces: `seedDemo(db): Promise<void>`, `resetDemoData(db): Promise<void>`, `DEMO_USERS`, `DEMO_LOGINS`, `addPerson(input)` in `src/demo/`. Production code outside the three allowed call sites imports nothing from `src/demo/`.

- [ ] **Step 1: Write the failing test**

Add `tests/demo-isolation.test.ts`: assert that importing the production modules `src/lib/library.ts`, `src/lib/stats.ts` and `src/lib/session.ts` does not pull in `src/demo/`, by reading their import lists. Assert `assertDemoOnly("demoSeed", MODE)` throws when the mode is production.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/demo-isolation.test.ts`
Expected: FAIL, demo code is still interleaved.

- [ ] **Step 3: Move the demo code**

Move `DEMO_USERS`, `DEMO_LOGINS`, the seed body and `resetLibraryData` into `src/demo/`. Rewrite the seed to produce one richer sample library instead of Central and Riverside, keeping deterministic output and the existing book, loan, fine, hold, review and activity volume. Move `addPerson` into `src/demo/person.ts`; it creates an active member directly by setting `users.role`. Move the role buttons into `src/demo/login.tsx`.

- [ ] **Step 4: Reduce production to three seams**

`src/auth.ts` registers the demo Credentials provider only when `isDemoMode`. `scripts/db-setup.ts` calls `seedDemo` only in demo. The cron route calls `resetDemoData` only in demo, keeping hold expiry, reminders, email delivery and pruning outside that branch. Every other production import of `src/demo/` must be gone.

- [ ] **Step 5: Run the test and full verification**

Run: `npx vitest run tests/demo-isolation.test.ts && npm test && npm run typecheck && npm run lint && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A src scripts tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "refactor: isolate demo code behind the mode gate"
```

---

### Task 5: Stop scoping business logic by library

**Files:**
- Modify: `src/lib/library.ts`, `src/lib/stats.ts`, `src/lib/reminders.ts`, `src/lib/ai.ts`, `src/app/(app)/**/page.tsx`, `src/lib/actions/{books,loans,fines,misc}.ts`, `src/app/api/{books/search,books/export,reports/export}/route.ts`
- Test: `tests/library.test.ts`

**Interfaces:**
- Consumes: `getLibrarySettings` from Task 3.
- Produces: the 17 functions in `src/lib/library.ts` and the 9 in `src/lib/stats.ts` without a `libraryId` parameter. Inserts still supply the retained library id, because the column is not dropped until Task 8.

- [ ] **Step 1: Write the failing test**

Add to `tests/library.test.ts`: `borrowBook`, `returnLoan` and `placeHold` are callable without a `libraryId` argument and still enforce their existing rules — loan limits, renewal limits, holds queue, fines. Delete the isolation describe block and the cross-library rejection cases; they test a concept that no longer exists.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/library.test.ts`
Expected: FAIL, the functions still require `libraryId`.

- [ ] **Step 3: Drop the parameter and the filters**

Move role storage from `memberships` onto `users.role` everywhere it is written or listed: the role-change action, member removal, and the Members page listing. `memberships` is dropped in Task 7, so no reference may survive this task.

Remove the `libraryId` parameter and every `eq(*.libraryId, ...)` filter from the 17 functions in `src/lib/library.ts` and the 9 in `src/lib/stats.ts`. Remove the cross-tenant "not found" guards. `addCopies` locks the retained settings row so barcode sequencing stays safe. `generateReminders` drops its per-library loop. `librarianSystemPrompt` builds from the single settings row. Update every page, action and API route to stop passing the id, while still inserting the retained id where the column requires it.

- [ ] **Step 4: Run the suite and typecheck**

Run: `npx vitest run tests/library.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "refactor: remove library scoping from business logic"
```

---

### Task 6: Make invitations single-library

**Files:**
- Modify: `src/lib/invitations.ts`, `src/lib/actions/invitations.ts`, `src/app/(app)/invitations/page.tsx`, `src/lib/sign-in-user.ts`
- Test: `tests/invitations.test.ts`, `tests/onboarding.test.ts`

**Interfaces:**
- Consumes: `users.role` from Task 1; `getLibrarySettings` from Task 3.
- Produces: `createInvitation(db, { email, role, createdBy, subjectUserId? }): Promise<Invitation>`; `listInvitations(db): Promise<InvitationView[]>`; `revokeInvitation(db, invitationId): Promise<void>`; `claimInvitations(db, email): Promise<Role | null>`; `grantFirstAdmin(db, userId, email): Promise<boolean>`.

- [ ] **Step 1: Write the failing tests**

Rewrite `tests/invitations.test.ts`: a claim sets `users.role` to the invited role; a second active invitation for the same email is rejected; claiming does not downgrade a user who already has a role. Replace the multi-library claim case with a single claim. Keep the expiry, revoke-then-reissue and normalisation cases. In `tests/onboarding.test.ts`, the bootstrap case must set `users.role` to `admin`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts`
Expected: FAIL, signatures still take a library.

- [ ] **Step 3: Drop library scoping from invitations**

Remove `libraryId` from every function signature in `src/lib/invitations.ts`. `claimInvitations` claims the one active invitation for the address and sets `users.role` in the same transaction, returning the claimed role or null. `grantFirstAdmin` sets `users.role = 'admin'` inside the existing `FOR UPDATE` lock when the role is null and no admin exists, and revokes that address's active invitations. Keep the zero-admin check inside the lock. Update the page and both actions to drop the current-library scope.

`invitations.library_id` is still `NOT NULL` until Task 8, so `createInvitation` must keep writing the retained library id internally even though no caller passes one. Read it from `getLibrarySettings(db)`. Removing that write belongs to Task 8, not here. Enforce one active invitation per email in code, since the database index changes in Task 8.

- [ ] **Step 4: Run the tests and typecheck**

Run: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A src tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "refactor: make invitations single-library"
```

---

### Task 7: Drop `memberships` from schema, migration and tests

**Files:**
- Modify: `src/lib/db/schema.ts`, `drizzle/0006_single_library.sql`, `drizzle/meta/_journal.json`, `tests/helpers/db.ts`, `tests/migrations.test.ts`, `tests/role-gate.test.ts`
- Test: `tests/migrations.test.ts`

**Interfaces:**
- Consumes: `users.role` populated by Task 1; no code reading `memberships` after Tasks 2–6.
- Produces: `src/lib/db/schema.ts` without a `memberships` table; `drizzle/0006_single_library.sql` containing the orphan-row deletion and the `memberships` drop; `tests/helpers/db.ts` with `makeLibrary(db)` creating only the settings row and `makeUser(db, role)` creating a user with that role and no membership.

- [ ] **Step 1: Write the failing migration test**

Add to `tests/migrations.test.ts` using `seedLegacyTenantData` from Task 1:

```ts
it("0006 drops memberships without losing roles", async () => {
  // seedLegacyTenantData, then run all migrations
  // assert users.role values match the precedence rule
  // assert the memberships table no longer exists
  // assert loans, fines, holds and activity for the retained library survive
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/migrations.test.ts`
Expected: FAIL, `memberships` still exists.

- [ ] **Step 3: Delete orphan rows and the table**

Extend `drizzle/0006_single_library.sql` after the backfill: delete rows belonging to non-retained libraries from activity, notifications, fines, holds, loans, books and invitations, letting `copies` and `reviews` go with their books; drop `memberships` and its two indexes; delete all `libraries` rows except the retained one. Remove the `memberships` table and its relations from `src/lib/db/schema.ts`.

- [ ] **Step 4: Update the helpers**

Rewrite `makeUser` in `tests/helpers/db.ts` to take a role and insert `users.role` directly, with no membership. Keep `makeLibrary` for creating the settings row. Update every test that called `makeUser(db, libraryId, role)`.

- [ ] **Step 5: Run the suite and typecheck**

Run: `npx vitest run tests/migrations.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A src drizzle tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "refactor: drop the memberships table"
```

---

### Task 8: Drop `library_id` and finish `0006`

**Files:**
- Modify: `src/lib/db/schema.ts`, `drizzle/0006_single_library.sql`, `drizzle/meta/_journal.json`, `tests/helpers/db.ts`, `tests/migrations.test.ts`, `tests/library.test.ts`, `tests/bootstrap.test.ts`
- Test: `tests/migrations.test.ts`, `tests/bootstrap.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–7.
- Produces: `src/lib/db/schema.ts` with no `library_id` on any table; `invitations_active_email_idx` unique on `email` where `status = 'active'`; final `drizzle/0006_single_library.sql`.

- [ ] **Step 1: Write the failing migration test**

Add to `tests/migrations.test.ts`:

```ts
it("0006 preserves retained data", async () => {
  // seedLegacyTenantData with a retained and a non-retained library,
  // then run all migrations
  // assert no library_id column remains on books, loans, holds, fines,
  //   notifications, activity or invitations
  // assert the retained library's loans, fines, holds, reviews and
  //   activity survive with their relationships
  // assert rows from the non-retained library are gone
  // assert the invitations unique index is now on email where active
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/migrations.test.ts`
Expected: FAIL, the columns still exist.

- [ ] **Step 3: Drop the columns and rebuild the index**

Extend `drizzle/0006_single_library.sql` to drop each `library_id` column with its foreign key and index, one table at a time, starting with `invitations`; drop `invitations_active_library_email_idx` and create `invitations_active_email_idx` unique on `email` where `status = 'active'`. Remove every `libraryId` column and library index from `src/lib/db/schema.ts`, and the `Library` relations that referenced `memberships`.

- [ ] **Step 4: Finish the helpers and the remaining tests**

Drop the `libraryId` parameter from `makeBook`, `makeLoan` and `makeHold`. Update `tests/bootstrap.test.ts` to assert one settings row is created from `LIBRARY_NAME` and `LIBRARY_CODE` and an existing row is untouched. Remove any test still asserting tenant isolation.

- [ ] **Step 5: Run full verification**

Run: `npm test && npm run typecheck && npm run lint && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add -A src drizzle tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "refactor: drop library_id and finish the single-library migration"
```

---

### Task 9: Documentation and final cleanup

**Files:**
- Modify: `README.md`, `.env.example`, `docs/DECISIONS.md`, `src/i18n/messages/{en,fr,es,it}.ts`
- Test: `tests/i18n.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1–8.
- Produces: documentation that matches the shipped behaviour; no unused i18n keys.

- [ ] **Step 1: Write the failing test**

Add to `tests/i18n.test.ts` an assertion that no message key mentioning library switching, multiple libraries or the library chooser survives in any of the four dictionaries.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/i18n.test.ts`
Expected: FAIL while stale keys remain.

- [ ] **Step 3: Update the documentation**

Rewrite the README deployment and demo sections for a single library: one `LIBRARY_NAME` and `LIBRARY_CODE`, the fixed barcode prefix, `FOLIO_MODE` as the only switch, and `DEMO_RESET` for the nightly demo reset. Correct `.env.example` accordingly. Add a `DECISIONS.md` entry recording that Folio is single-library by decision, why tenancy was removed, and that the demo is isolated in `src/demo/` behind three gated call sites. Delete the stale i18n keys from all four dictionaries.

- [ ] **Step 4: Run the suite and typecheck**

Run: `npx vitest run tests/i18n.test.ts && npm test && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add -A README.md .env.example docs src/i18n tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "docs: describe the single-library deployment"
```
