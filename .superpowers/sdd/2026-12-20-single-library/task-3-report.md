# Task 3 Report: Remove the tenancy user experience

## Implemented
- Added `src/lib/settings.ts` with `getLibrarySettings(db): Promise<Library | null>` returning the earliest settings row.
- Deleted `src/lib/tenancy.ts`, `src/components/shell/library-switcher.tsx`, and all cookie/switch/create/remember flows.
- Removed `CurrentUser.libraries` and `loadMemberships`; `CurrentUser.role` now documented as global.
- Removed library chooser, switcher props, per-library notification label, and new-library settings UI.
- Kept `/catalog` and `/catalog/[id]`; both now use the single settings row.
- Removed stale tenancy i18n keys from all four dictionaries.
- Updated affected test fixtures and public-catalog test behavior.

## Tests
- RED: `npx vitest run tests/tenancy-removal.test.ts` failed because `src/lib/tenancy.ts` still exported `LIBRARY_COOKIE`.
- GREEN: `npx vitest run tests/tenancy-removal.test.ts` passed: 1 test.
- Focused i18n: `npx vitest run tests/i18n.test.ts tests/tenancy-removal.test.ts` passed: 10 tests.
- Full suite: `npm test` passed: 14 files, 95 tests.

## Checks
- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed; `/catalog` and `/catalog/[id]` compile successfully.

## TDD Evidence
- RED observed at 23:43:24.
- GREEN observed at 23:48:08.

## Files Changed
- Modified shell, settings, catalogue, auth, actions, session, public catalog, bootstrap, invitations, login and i18n files.
- Deleted tenancy module and library switcher component.
- Added settings module and tenancy-removal test.
- Updated existing library and invitation tests.

## Commit
- `71d87f1 feat: remove library switching and tenancy UI`

## Self-review
- Working tree clean after commit.
- No `LIBRARY_COOKIE` reference remains in `src/` or `tests/`.
- No `switchLibrary`, `createLibrary`, or `rememberLibrary` implementation/export remains.
- No `CurrentUser.libraries` or `loadMemberships` implementation remains.
- Library switcher and library chooser removed.
- `/catalog` and `/catalog/[id]` remain present.
- Four-language i18n parity passes.
- Build passes.

## Important Finding Fix
- Replaced genre, author, and tag link interpolation in `src/app/catalog/[id]/page.tsx` with `catalogFilterHref`, which starts query strings with `?` and encodes values via `URLSearchParams`.
- Reviewed the full detail page and `src/app/catalog/page.tsx`; found no other malformed catalogue query links. Catalogue list form and clear-filter links are valid.
- Added `tests/catalog-links.test.ts`. It tests generated hrefs directly and parses them with `URL`, without mocking the router. Cases cover genre, author, and tag values containing reserved characters.

## Verification

- `npx vitest run tests/catalog-links.test.ts` (before helper implementation): failed as expected because `@/lib/catalog-links` did not exist; output: `Error: Cannot find package '@/lib/catalog-links' imported from D:/Projects/FolioLibrary/tests/catalog-links.test.ts`. Exit code 1.
- `npx vitest run tests/catalog-links.test.ts` (after implementation): `Test Files  1 passed (1)`; `Tests  3 passed (3)`; exit code 0.
- `npx vitest run tests/tenancy-removal.test.ts`: `Test Files  1 passed (1)`; `Tests  1 passed (1)`; exit code 0.
- `npm test`: `Test Files  15 passed (15)`; `Tests  98 passed (98)`; exit code 0.
- `npm run typecheck`: `Generating route types...`; `✓ Types generated successfully`; exit code 0.
- `npm run lint`: completed with no diagnostics; exit code 0.
- `npm run build`: compiled successfully; TypeScript finished; static pages generated (23/23); `/catalog` and `/catalog/[id]` listed; exit code 0.

## Finding Fix Commit
- `fix: repair public catalogue filter links`
