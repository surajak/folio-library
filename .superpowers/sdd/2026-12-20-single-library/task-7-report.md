# Task 7 Report

## Implemented
- Appended destructive and table-drop SQL to `drizzle/0006_single_library.sql` after the existing Task 1 statements.
- Deleted orphaned activity, notifications, fines, holds, loans, books and invitations for non-retained libraries.
- Dropped memberships indexes and table, then deleted non-retained library rows.
- Retained library is selected by earliest `created_at`, with `id` tie-breaker.
- Reworked `makeUser(db, role, name?)` and updated test call sites to insert `users.role` directly.
- Added `seedLegacyTenantData` and migration coverage for role precedence, table removal and retained loan/fine/hold/activity survival.

## Tests
- RED: `npx vitest run tests/migrations.test.ts` initially failed because `memberships` still existed.
- GREEN: `npx vitest run tests/migrations.test.ts` passed: 4 tests.
- Focused role/migration run passed: 6 tests.
- Full suite: `npm test` passed, 16 files and 112 tests.
- `npm run typecheck` passed.
- `npm run lint` passed with no warnings after cleanup.
- `npm run build` passed.

## Files Changed
- `drizzle/0006_single_library.sql`
- `tests/helpers/db.ts`
- `tests/helpers/single-library.ts`
- `tests/migrations.test.ts`
- `tests/bootstrap.test.ts`
- `tests/invitation-validation.test.ts`
- `tests/invitations.test.ts`
- `tests/library.test.ts`
- `tests/onboarding.test.ts`
- `tests/sign-in-user.test.ts`

## Self-Review
- Task 1 add-column and backfill statements remain unchanged and are followed by new statements.
- No `library_id` column is dropped.
- Retained-library selection is deterministic by `created_at`, then `id`.
- No membership table or membership references remain in `src/lib/db/schema.ts` or application source.
- `makeLibrary` continues to create only settings rows.
- `makeUser` creates users with direct role values and no membership.

## Concerns
- None.

## Reviewer Finding Fixes

- Finding 5: checked `src/lib/db/schema.ts` lines 289-341 and searched for `memberships` and `membershipsRelations`; no memberships table definition or relations remain. No schema edit was needed.
- Findings 1-4: migration assertions now verify the retained library ID and name, retained book/copy/loan/fine/hold/activity/review IDs, and library ownership across each retained relationship. Left joins expose broken references rather than hiding them.
- Added a second retained copy and reviews for both retained and non-retained books. Exact surviving-row assertions prove cascaded removal of non-retained copies and reviews.
- Seeded libraries with equal `created_at`; inserted the higher-ID non-retained library first. Migration must retain the lower-ID library by the `id` tie-break.
- RED check: `npx vitest run tests/migrations.test.ts` failed on the missing second retained copy; expected two rows, received one. After fixture updates, the same command passed.

### Final Verification Commands and Output

- Command: `npx vitest run tests/migrations.test.ts`

```text
 RUN  v5.1.1 D:/Projects/FolioLibrary

 Test Files  1 passed (1)
      Tests  4 passed (4)
   Start at  02:29:59
   Duration  15.20s (tests 98%, import 1%, transform 1%)
```

- Command: `npm test`

```text
> library-management@0.1.0 test
> vitest run

 RUN  v5.1.1 D:/Projects/FolioLibrary

 Test Files  16 passed (16)
      Tests  112 passed (112)
   Start at  02:30:27
   Duration  107.33s (tests 91%, import 8%, transform 1%)
```

- Command: `npm run typecheck`

```text
> library-management@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

- Command: `npm run lint`

```text
> library-management@0.1.0 lint
> eslint
```

- Command: `npm run build`

```text
> library-management@0.1.0 build
> next build

▲ Next.js 16.4.6 (Turbopack)
✓ Running next.config.ts took 152ms

  Creating an optimized production build ...
✓ Compiled successfully in 80s
  Running TypeScript ...
  Finished TypeScript in 9.4s ...
  Collecting page data using 3 workers ...
  Generating static pages using 3 workers (0/23) ...
  Generating static pages using 3 workers (5/23)
  Generating static pages using 3 workers (11/23)
  Generating static pages using 3 workers (17/23)
✓ Generating static pages using 3 workers (23/23) in 744ms
  Finalizing page optimization ...

Route (app)
┌ ƒ /
├ ƒ /_not-found
├ ƒ /activity
├ ƒ /api/ai
├ ƒ /api/auth/[...nextauth]
├ ƒ /api/books/autofill
├ ƒ /api/books/export
├ ƒ /api/books/search
├ ƒ /api/cron/daily
├ ƒ /api/reports/export
├ ƒ /assistant
├ ƒ /books
├ ƒ /books/[id]
├ ƒ /books/[id]/edit
├ ƒ /books/new
├ ƒ /catalog
├ ƒ /catalog/[id]
├ ƒ /dashboard
├ ƒ /invitations
├ ƒ /loans
├ ƒ /login
├ ƒ /members
├ ƒ /no-access
├ ƒ /reports
└ ƒ /settings

ƒ  (Dynamic)  server-rendered on demand
```
