# Task 8 Report

## Implemented
- Appended destructive Task 8 statements to `drizzle/0006_single_library.sql` without rewriting earlier SQL.
- Dropped foreign keys, indexes, and `library_id` columns table-by-table, starting with invitations.
- Added unique partial `invitations_active_email_idx` on `email` where `status = 'active'`.
- Removed tenant columns and library indexes/relations from `src/lib/db/schema.ts`.
- Removed remaining tenant writes and lookups from runtime source and demo seed code.
- Removed `createInvitation` library lookup/write and invitation tenant field usage.
- Dropped `libraryId` parameters from test helpers and updated callers.
- Updated migration and bootstrap coverage; removed tenant-isolation assertion.

## Tested
- RED: `npx vitest run tests/migrations.test.ts` failed because `library_id` remained on a table.
- GREEN: `npx vitest run tests/migrations.test.ts` passed, 5 tests.
- Focused: migrations/bootstrap passed, 8 tests.
- Focused: library/invitations passed, 47 tests.
- Full suite: `npm test` passed, 16 files and 113 tests.
- `npm run typecheck` passed.
- `npm run lint` passed with no warnings.
- `npm run build` passed.

## Files changed
- `drizzle/0006_single_library.sql`
- `src/app/(app)/layout.tsx`
- `src/components/shell/notifications-bell.tsx`
- `src/demo/seed.ts`
- `src/lib/actions/books.ts`
- `src/lib/actions/library.ts`
- `src/lib/actions/misc.ts`
- `src/lib/db/schema.ts`
- `src/lib/invitations.ts`
- `src/lib/library.ts`
- `src/lib/public-catalog.ts`
- `src/lib/reminders.ts`
- `tests/bootstrap.test.ts`
- `tests/helpers/db.ts`
- `tests/invitations.test.ts`
- `tests/library.test.ts`
- `tests/migrations.test.ts`

## TDD evidence
RED command: `npx vitest run tests/migrations.test.ts`
RED result: failed assertion that `library_id` column remained.

GREEN command: `npx vitest run tests/migrations.test.ts`
GREEN result: 5/5 migration tests passed.

## Self-review
- No `libraryId` or `library_id` references remain in `src/` or test source property/caller patterns.
- `0006` only appends statements after prior Task 1 and Task 7 SQL.
- Migration drops each index/foreign key before the column it constrains.
- Invitations active index is unique by email with an active-status predicate.
- Retained data survives migration test coverage; non-retained tenant rows are excluded.
- Circulation, library, invitation, and migration focused tests pass.
- Working tree is clean after commit.

## Concerns
- None.

## Reviewer finding fixes
- Removed the settings lookup that blocked invitation creation without a library row. Kept invitation audit logging; its library name now comes from the earliest settings row when present, otherwise audit stores `null`.
- Updated settings through `getLibrarySettings(db)`, the existing canonical earliest-settings-row helper, rather than authorized user tenant data. The action fails explicitly if settings row is absent.
- Removed stale cross-library comment and blank lines in books/loans index arrays.
- Added invitation coverage for creation and audit without settings, plus an assertion that audit retains library name when settings exist.
- Added settings action coverage with authorized user lacking library context. Added the required library fixture to two claim tests that previously returned early without settings.
- No migration changes; `0006` remained untouched.

## Fix verification
- RED: `npx vitest run tests/invitations.test.ts tests/library.test.ts tests/migrations.test.ts` — expected failures reproduced: invitation rejected without settings; settings action read `user.library.id`. Two claim tests also exposed missing library fixtures, which were added.
- GREEN: `npx vitest run tests/invitations.test.ts tests/library.test.ts tests/migrations.test.ts` — `Test Files  3 passed (3)`; `Tests  54 passed (54)`.
- `npm test` — `Test Files  16 passed (16)`; `Tests  115 passed (115)`.
- `npm run typecheck` — `✓ Types generated successfully`; `tsc --noEmit` passed.
- `npm run lint` — completed with no output or warnings.
- `npm run build` — `✓ Compiled successfully in 66s`; typecheck and static generation passed; all 23 pages generated.

## Deterministic settings-row fix (2026-12-21)

- Added `id ASC` as the tie-break after `created_at ASC` in `getLibrarySettings`, invitation audit lookup, library locking, and public-catalog lookup.
- Routed invitation revoke and claim lookups through `getLibrarySettings` so all single-row settings reads share canonical ordering.
- Added a real-database regression test: insert the higher ID first, give both rows identical timestamps, then assert the lower ID wins.
- Left `drizzle/0006_single_library.sql` unchanged; its retained-row selection already uses both columns.
- Search found no other earliest-library selection lacking the tie-break. `src/lib/library.ts` locks by exact library ID, not an ambiguous single-row lookup.

### Regression test evidence

Command:
```text
npx vitest run tests/invitations.test.ts -t "selects the lower id"
```

Before fix:
```text
FAIL tests/invitations.test.ts > invitations > selects the lower id when settings rows share the earliest timestamp
Expected: "00000000-0000-0000-0000-000000000001"
Received: "00000000-0000-0000-0000-000000000002"
```

After fix: `Test Files  1 passed (1)`; `Tests  1 passed | 10 skipped (11)`.

### Required verification

- `npx vitest run tests/migrations.test.ts tests/invitations.test.ts` — `Test Files  2 passed (2)`; `Tests  16 passed (16)`.
- `npm test` — `Test Files  16 passed (16)`; `Tests  116 passed (116)`.
- `npm run typecheck` — `✓ Types generated successfully`; `tsc --noEmit` passed.
- `npm run lint` — completed with no output or warnings.
- `npm run build` — `✓ Compiled successfully in 67s`; TypeScript passed; static generation completed for all 23 pages.
