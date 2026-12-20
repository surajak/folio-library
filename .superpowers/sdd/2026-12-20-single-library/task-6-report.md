# Task 6 Report: Make invitations single-library

## Implemented
- Removed library arguments from invitation create, list, revoke, claim, and first-admin grant APIs.
- `createInvitation` reads the retained library settings and writes `invitations.library_id` internally. The column remains NOT NULL.
- Added code-level one-active-invitation-per-email enforcement.
- Made claim transactional; it sets `users.role` from the invitation only when null and returns the existing role or invited role.
- Made first-admin grant transactional with `FOR UPDATE`, an in-lock zero-admin check, a null-role check, and active-invitation revocation.
- Updated Invitations page, server actions, sign-in onboarding caller, and bootstrap recovery caller.
- Rewrote invitation tests for single claim, duplicate active invite rejection, no-downgrade, expiry, reissue, and normalization.
- Updated bootstrap test to assert `users.role = admin`.

## Tests
- RED: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts` failed before implementation on old library-based signatures and missing retained library ID writes.
- GREEN: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts` passed: 2 files, 13 tests.
- Full suite: `npm test` passed: 16 files, 110 tests.
- Focused suite passed after stale caller cleanup.

## Checks
- `npm run typecheck`: passed.
- `npm run lint`: passed with no warnings after removing the unused revoke authorization variable.
- `npm run build`: passed; Next.js production build completed.

## Files changed
- `src/lib/invitations.ts`
- `src/lib/actions/invitations.ts`
- `src/app/(app)/invitations/page.tsx`
- `src/lib/bootstrap.ts`
- `tests/invitations.test.ts`
- `tests/onboarding.test.ts`
- `tests/helpers/db.ts`
- `tests/invitation-validation.test.ts`
- `tests/sign-in-user.test.ts`

## TDD evidence
- RED command: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts`
- RED result: 7 failures; old implementation passed library IDs as null and had stale multi-library return values/signatures.
- GREEN command: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts`
- GREEN result: 2 files passed, 13 tests passed.

## Self-review findings
- Retained library ID is still written on invitation inserts through `getLibrarySettings(tx).id`.
- Claim and grant run inside database transactions.
- The zero-admin count runs after locking the retained library row in `grantFirstAdmin`.
- No invitation caller passes a library ID.
- Full suite, typecheck, lint, and build pass.

## Concerns
- None.

## Reviewer Finding Fix: Claim Role Race
- Changed `claimInvitations` to update `users.role` only where the current role is null, with `RETURNING` for the role actually written.
- When the conditional update finds an existing role, claim re-reads and returns that retained role. Invitation transaction, library `FOR UPDATE`, and audit write remain intact.
- Added `keeps a role assigned after the initial read while claiming`. It injects an admin role after the initial user read and before the role update, then asserts both returned and stored role remain admin.
- Test limitation: PGlite test simulates the interleaving inside one transaction. It proves conditional-update behavior against a changed row, but does not prove separate-connection lock scheduling or production postgres.js behavior.

### Verification Commands and Output
- RED: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts` — expected failure before fix: `expected 'member' to be 'admin'`; 1 failed, 13 passed.
- GREEN: `npx vitest run tests/invitations.test.ts tests/onboarding.test.ts` — `Test Files  2 passed (2)`; `Tests  14 passed (14)`.
- `npm test` — `Test Files  16 passed (16)`; `Tests  111 passed (111)`.
- `npm run typecheck` — `Generating route types...`; `✓ Types generated successfully`; exit code 0.
- `npm run lint` — no diagnostics; exit code 0.
- `npm run build` — `✓ Compiled successfully in 65s`; TypeScript finished; static pages generated `23/23`; exit code 0.
