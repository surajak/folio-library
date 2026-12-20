# Task 4 Report: Isolate demo code behind one seam

## Status
DONE

## What changed
- Moved demo users, login presentation, seed, reset, and add-person logic into `src/demo/` modules.
- Reworked demo seed as one deterministic `Folio Central Library` catalogue with comparable sample volume.
- Demo users now receive active `users.role` values directly.
- `src/auth.ts` registers the Credentials provider only in demo mode.
- `scripts/db-setup.ts` seeds only in demo mode and refuses production mode.
- Daily cron reset is demo-gated; hold expiry, reminders, email delivery, and notification pruning remain outside the branch.
- Login card keeps demo role buttons and production Google sign-in.
- Removed old `src/lib/db/seed.ts`, manual reset UI/action, and add-person UI/action.
- Added demo isolation test coverage for the exact four allowed import call sites.

## TDD evidence
RED:
- `npx vitest run tests/demo-isolation.test.ts` — failed initially with missing demo login seam and interleaved demo code.
- Initial seed test run exposed duplicate demo users until reset/upsert behavior was fixed.

GREEN:
- `npx vitest run tests/demo-isolation.test.ts tests/demo-action-guards.test.ts tests/library.test.ts` — 43 tests passed.
- `npm test` — 16 files, 102 tests passed.

## Verification
- `npm run typecheck` — passed.
- `npm run lint` — passed with no warnings after cleanup.
- `npm run build` — passed.

## Commits
- `48e0e86 refactor: isolate demo code behind the mode gate`

## Files changed
- Created: `src/demo/users.ts`, `src/demo/seed.ts`, `src/demo/reset.ts`, `src/demo/person.ts`, `src/demo/login.tsx`, `tests/demo-isolation.test.ts`
- Modified: `src/auth.ts`, `scripts/db-setup.ts`, `src/app/api/cron/daily/route.ts`, `src/app/login/login-card.tsx`, demo guard tests, library tests, and demo-only UI/action files.
- Deleted: `src/lib/db/seed.ts`

## Self-review findings
- The isolation test confirms only the four R8 call sites import `src/demo/`.
- The login card imports demo presentation code only for demo rendering and still renders Google sign-in in production.
- Production setup exits before demo seed work and no production seed import remains.
- Reset functions throw through `assertDemoOnly` in production mode.
- The daily cron performs hold expiry, reminders, email delivery, and pruning regardless of demo mode.
- Demo seed keeps one library and deterministic values, with 40 titles and comparable copies, loans, fines, holds, reviews, and activity.

## Concerns
- Manual add-person and manual reset UI/actions were removed. R8 permits only the four listed import call sites, so they cannot remain without violating production business-logic isolation.

## Follow-up correction: R9 presentation call sites

### Changes
- Restored the Members-page Add person workflow. Demo admins can add people with member, librarian, or admin roles.
- Added authenticated demo server actions for adding a person and resetting demo data. Both actions reject production mode.
- Restored the Settings-page reset confirmation, rendered only when `isDemoMode` is true.
- Kept `src/demo/person.ts` assigning the selected role to `users.role`, so newly added people become active members.
- Expanded isolation coverage to scan all `src/lib/**` TypeScript modules except `src/lib/mode.ts`, including `src/lib/actions/**`.
- Asserted the exact six allowed importers and checked each importer’s `isDemoMode` gate.
- TDD RED failed before implementation on missing gated call sites and UI guards. Final isolation suite passes.

### Verification commands and output

`npx vitest run tests/demo-isolation.test.ts`
```text
 RUN  v5.1.1 D:/Projects/FolioLibrary

 Test Files  1 passed (1)
      Tests  9 passed (9)
   Start at  00:31:07
   Duration  740ms (tests 57%, transform 24%, import 11%, worker 8%)
```

`npm test`
```text
> library-management@0.1.0 test
> vitest run


 RUN  v5.1.1 D:/Projects/FolioLibrary


 Test Files  16 passed (16)
      Tests  107 passed (107)
   Start at  00:31:13
   Duration  93.30s (tests 91%, import 8%, transform 1%)
```

`npm run typecheck`
```text
> library-management@0.1.0 typecheck
> next typegen && tsc --noEmit

Generating route types...
✓ Types generated successfully
```

`npm run lint`
```text
> library-management@0.1.0 lint
> eslint
```

`npm run build`
```text
> library-management@0.1.0 build
> next build

▲ Next.js 16.4.6 (Turbopack)
✓ Running next.config.ts took 132ms

  Creating an optimized production build ...
✓ Compiled successfully in 64s
  Running TypeScript ...
  Finished TypeScript in 18.5s ...
  Collecting page data using 3 workers ...
  Generating static pages using 3 workers (0/23) ...
  Generating static pages using 3 workers (5/23)
  Generating static pages using 3 workers (11/23)
  Generating static pages using 3 workers (17/23)
✓ Generating static pages using 3 workers (23/23) in 784ms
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
