# Staff-Approved Borrowing Requests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the member's "Borrow for X days" into a 30-minute, staff-approved request that reserves one copy and becomes a loan only on explicit checkout, while leaving direct staff issue and all existing circulation untouched.

**Architecture:** A new `borrow_requests` table holds a short-lived claim on one copy. A focused domain module owns the lifecycle (create, checkout, withdraw, expiry, cancellation) and runs every state change in a transaction with row locks. Availability and hold promotion each gain one subtractor for pending claims. The existing borrow path is hooked so a self-borrow or direct staff issue closes a pending claim. UI reuses the Loans page desk and mine tabs; no new module.

**Tech Stack:** Next.js 16 App Router and Server Actions, Drizzle ORM, Postgres/PGlite, Vitest, typed four-language i18n.

**Spec:** `docs/superpowers/specs/2026-12-21-borrowing-requests-design.md`

## Global Constraints

- Single library. Do not reintroduce multi-library behaviour.
- Migration is additive only. `0000`–`0007` are untouched. New migration is `0008_borrow_requests.sql`.
- Request lifetime is exactly 30 minutes: `expiresAt = createdAt + 30 * 60 * 1000`. No 5-day expiry.
- A request reserves one specific copy. A member may hold at most one pending request per book.
- Eligibility is re-validated at checkout, not only at request time.
- Direct staff issue (`borrowBook` with `forUserId`/`barcode`, gated on `loans:manage`) stays available and unchanged; it closes a pending request on the same book in the same transaction.
- Members see and cancel only their own requests. Checkout and staff withdrawal require `loans:manage`.
- Expired, withdrawn and fulfilled requests can never be checked out.
- Notifications are member in-app, flowing through the existing email pipeline; no staff-facing email, no new provider.
- Money, fines, holds, renewals and check-in keep their current behaviour.
- Four-language i18n parity and placeholder equality must hold.
- Tests run with `npm test`; checks are `npm run typecheck`, `npm run lint`, `npm run build`.
- Commit with `git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit ...`; the repo has no configured identity.

## Review Focus

- Two staff check out the same pending request at once: exactly one loan must exist and the request must end fulfilled once. Pinned in Task 4 (`concurrent checkout yields one loan`).
- A member requests a book with no claimable copy: the request is refused and no row is written. Pinned in Task 2 (`refuses when no copy is claimable`).
- A pending request lapses at 30 minutes and must not be checkout-able even before any sweep runs. Pinned in Task 6 (`lapsed request cannot be checked out`).
- Taking the last copy closes the rest of the line as expired with reason `copy_unavailable`. Pinned in Task 5 (`taking the last copy cancels the line`).
- A member cannot check out a request or read another member's requests. Pinned in Task 8 (`members are scoped to their own requests`).

---

### Task 1: Schema and migration 0008

**Files:**
- Modify: `src/lib/db/schema.ts`, `drizzle/meta/_journal.json`, `tests/migrations.test.ts`
- Create: `drizzle/0008_borrow_requests.sql`

**Interfaces:**
- Consumes: nothing.
- Produces: enum `borrowRequestStatus` = `pending | fulfilled | withdrawn | expired`; table `borrowRequests` with columns `id`, `bookId`, `copyId`, `userId`, `requestedDays`, `status`, `createdAt`, `expiresAt`, `closedById`, `closedAt`, `closeReason`; three new `notification_kind` values `request_fulfilled`, `request_withdrawn`, `request_expired`; exported types `BorrowRequest` and `BorrowRequestStatus`.

- [ ] **Step 1: Write the failing migration test**

Add to `tests/migrations.test.ts`: run all migration files over an empty PGlite, then assert the `borrow_requests` table exists with the eleven columns, the `borrowRequestStatus` enum has the four values, and `notification_kind` contains the three new values. Assert existing tables are unchanged.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/migrations.test.ts`
Expected: FAIL, `borrow_requests` does not exist.

- [ ] **Step 3: Add the schema and migration**

In `src/lib/db/schema.ts` add the enum and table following the existing style, with foreign keys to `books`, `copies`, `users` (set null for `closedById`) and indexes `(bookId, status)`, `(userId, status)`, `(copyId, status)`. Write `drizzle/0008_borrow_requests.sql` with the `CREATE TYPE`, `ALTER TYPE ... ADD VALUE` for the three notification kinds, `CREATE TABLE` and the three `CREATE INDEX`, using `--> statement-breakpoint`. Append journal entry `idx: 8`, tag `0008_borrow_requests`.

- [ ] **Step 4: Run the test again**

Run: `npx vitest run tests/migrations.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/schema.ts drizzle/0008_borrow_requests.sql drizzle/meta/_journal.json tests/migrations.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: add borrow_requests table and migration"
```

---

### Task 2: Request creation and claim computation

**Files:**
- Create: `src/lib/borrow-requests.ts`, `tests/borrow-requests.test.ts`

**Interfaces:**
- Consumes: `borrowRequests` from Task 1; `getLibrarySettings` from `src/lib/settings.ts`; availability helpers from `src/lib/library.ts`.
- Produces: `REQUEST_TTL_MS = 30 * 60 * 1000`; `claimableCopy(db, bookId): Promise<Copy | null>`; `createBorrowRequest(db, { bookId, userId }): Promise<BorrowRequest>`; `isRequestLive(request, now): boolean`; `listPendingRequests(db): Promise<RequestView[]>`; `listMemberRequests(db, userId): Promise<RequestView[]>`, where `RequestView` carries id, book title, copy barcode, member name, requestedDays, status, createdAt, expiresAt.

- [ ] **Step 1: Write the failing tests**

In `tests/borrow-requests.test.ts`: `creates a pending request claiming a free copy` (assert `status = pending`, `copyId` equals the first free copy by barcode, `requestedDays` equals the library `loanDays`, `expiresAt = createdAt + 30min`); `refuses when no copy is claimable` (all copies on loan, ready-hold-bound or already claimed → throws, and no row written); `refuses a second pending request for the same book by the same member`; `listPendingRequests orders by createdAt and includes the claim details`; `listMemberRequests returns only that member's requests`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/borrow-requests.test.ts`
Expected: FAIL, module does not exist.

- [ ] **Step 3: Implement creation and claiming**

`claimableCopy` selects an active copy that is not on an active loan, not bound to a ready hold, and not claimed by a pending request, ordered by barcode ascending, limit 1. `createBorrowRequest` rejects when the member already has a pending request on the book, when `claimableCopy` is null, and otherwise inserts with `requestedDays` from the library settings and `expiresAt = createdAt + REQUEST_TTL_MS`. Wrap the read-and-insert in a transaction that locks the book row so two concurrent requests cannot claim one copy.

- [ ] **Step 4: Run the tests again**

Run: `npx vitest run tests/borrow-requests.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/borrow-requests.ts tests/borrow-requests.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: create borrowing requests with a 30-minute copy claim"
```

---

### Task 3: Availability and hold-queue subtractor

**Files:**
- Modify: `src/lib/library.ts`, `tests/library.test.ts`

**Interfaces:**
- Consumes: `borrowRequests` from Task 1.
- Produces: the shared availability figure now equals `totalCopies − activeLoans − readyHolds − pendingClaims`, used by both `withAvailability` and `processHoldQueue`.

- [ ] **Step 1: Write the failing tests**

Add to `tests/library.test.ts`: a pending request reduces reported availability by one; a pending request blocks hold promotion of the next waiting hold while it is live; once the request is fulfilled or withdrawn, availability and promotion return to their prior values.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/library.test.ts`
Expected: FAIL, pending claims are not subtracted.

- [ ] **Step 3: Add the subtractor**

Add a `pendingClaimsSql` helper counting `borrowRequests` with `status = 'pending'` and a live `expiresAt`, and subtract it in `withAvailability` and in `processHoldQueue`'s `free` computation. Do not change any other availability behaviour.

- [ ] **Step 4: Run the tests and the full suite**

Run: `npx vitest run tests/library.test.ts && npm test`
Expected: PASS, no regression in existing circulation tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/library.ts tests/library.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: subtract pending request claims from availability and hold promotion"
```

---

### Task 4: Checkout

**Files:**
- Modify: `src/lib/borrow-requests.ts`, `tests/borrow-requests.test.ts`

**Interfaces:**
- Consumes: `createBorrowRequest`, `isRequestLive` from Task 2; `borrowBook` eligibility logic from `src/lib/library.ts`.
- Produces: `checkoutBorrowRequest(db, { requestId, actorId }): Promise<{ loan, barcode, title, memberName }>`; throws `LibraryError` when the request is not pending, is lapsed, the copy is gone, or the member fails any eligibility check.

- [ ] **Step 1: Write the failing tests**

`checkout creates one loan dated from checkout` (assert `borrowedAt` is now, `dueAt = borrowedAt + requestedDays`, `issuedById = actorId`, request `status = fulfilled`); `concurrent checkout yields one loan` (two simultaneous `checkoutBorrowRequest` calls produce exactly one loan and one fulfilled request); `refuses a lapsed request`; `refuses when the claimed copy is no longer free`; `refuses a member blocked by fines or loan limit`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/borrow-requests.test.ts`
Expected: FAIL, `checkoutBorrowRequest` does not exist.

- [ ] **Step 3: Implement checkout**

One transaction: lock the book row and the request row; require `status = pending` and `expiresAt > now`; require the claimed copy still free and not hold-bound; re-run every eligibility check `borrowBook` performs for the member; insert the loan with `borrowedAt = now`, `dueAt = now + requestedDays * DAY`, `issuedById = actorId`; conditionally update the request `pending → fulfilled` using `WHERE status = 'pending'` so a racing second checkout matches zero rows; write the `loan.request.fulfilled` activity row.

- [ ] **Step 4: Run the tests again**

Run: `npx vitest run tests/borrow-requests.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/borrow-requests.ts tests/borrow-requests.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: staff checkout fulfils a borrowing request in one transaction"
```

---

### Task 5: Withdraw and cancellation of the line

**Files:**
- Modify: `src/lib/borrow-requests.ts`, `tests/borrow-requests.test.ts`

**Interfaces:**
- Consumes: Task 2 helpers.
- Produces: `withdrawBorrowRequest(db, { requestId, actorId, isStaff }): Promise<void>`; `cancelOrphanedRequests(db): Promise<number>`.

- [ ] **Step 1: Write the failing tests**

`member can withdraw their own pending request`; `staff can withdraw any pending request`; `withdrawn request cannot be checked out`; `taking the last copy cancels the line` (two members request one book with one copy impossible, so instead: member A claims the only copy, a loan is created for A, member B's pending request — created before, now orphaned — is closed by `cancelOrphanedRequests` as `expired` with `closeReason = 'copy_unavailable'`).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/borrow-requests.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement withdrawal and cancellation**

`withdrawBorrowRequest` requires the caller to be the owner or staff, requires `status = pending`, sets `status = withdrawn`, `closedById`, `closedAt`, writes the `loan.request.withdrawn` activity row and a member notification. `cancelOrphanedRequests` flips every pending request whose claimed copy is no longer free or whose request is lapsed, to `expired`, setting `closeReason` to `copy_unavailable` or `time`, and notifies the member.

- [ ] **Step 4: Run the tests again**

Run: `npx vitest run tests/borrow-requests.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/borrow-requests.ts tests/borrow-requests.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: withdraw requests and cancel the line when a copy is taken"
```

---

### Task 6: Expiry, lazy enforcement and the cron sweep

**Files:**
- Modify: `src/lib/borrow-requests.ts`, `src/app/api/cron/daily/route.ts`, `tests/daily-cron.test.ts`

**Interfaces:**
- Consumes: `isRequestLive`, `cancelOrphanedRequests` from Tasks 2 and 5.
- Produces: `expireLapsedRequests(db): Promise<number>`; the cron route calls it and `cancelOrphanedRequests` before reminders.

- [ ] **Step 1: Write the failing tests**

Add to `tests/daily-cron.test.ts`: the cron flips lapsed pending requests to `expired` with `closeReason = 'time'`, notifies the members, and leaves fulfilled and withdrawn rows untouched; a non-cron read treats a lapsed pending request as expired without any sweep having run.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/daily-cron.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement lazy expiry and the sweep**

`isRequestLive` returns false once `expiresAt` has passed, and every read path (member list, staff list, checkout) uses it so correctness never depends on the scheduler. `expireLapsedRequests` flips lapsed pending rows to `expired` with `closeReason = 'time'` and notifies. Call it and `cancelOrphanedRequests` from the cron route before `generateReminders`, inside the existing authenticated handler.

- [ ] **Step 4: Run the tests and the full suite**

Run: `npx vitest run tests/daily-cron.test.ts && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/borrow-requests.ts src/app/api/cron/daily/route.ts tests/daily-cron.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: expire borrowing requests lazily and via the daily cron"
```

---

### Task 7: Self-borrow and direct staff issue close a pending request

**Files:**
- Modify: `src/lib/library.ts`, `tests/library.test.ts`

**Interfaces:**
- Consumes: `borrowRequests` from Task 1.
- Produces: `borrowBook` prefers the member's claimed copy when they have a pending request on the book, and closes that request as fulfilled in the same transaction; direct staff issue to a member with a pending request on the book closes it too.

- [ ] **Step 1: Write the failing tests**

`self-borrow of a claimed copy fulfils the request` (member with a pending request borrows; the loan's `copyId` equals the claimed `copyId`; the request is fulfilled); `direct staff issue closes a pending request on the same book`; `direct staff issue is unchanged when there is no request` (existing behaviour intact).

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/library.test.ts`
Expected: FAIL.

- [ ] **Step 3: Hook the borrow path**

In `borrowBook`, when the target member has a pending request on the book, select that request's claimed copy instead of the first free copy, and after inserting the loan conditionally flip the request to `fulfilled` with `closedById` set to the actor. Leave the no-request path byte-for-byte as it is.

- [ ] **Step 4: Run the tests and the full suite**

Run: `npx vitest run tests/library.test.ts && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/library.ts tests/library.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: borrowing closes a pending request on the same book"
```

---

### Task 8: Server actions and authorization

**Files:**
- Create: `src/lib/actions/borrow-requests.ts`, `tests/borrow-request-actions.test.ts`

**Interfaces:**
- Consumes: all domain functions from Tasks 2–6; `authorize` and `can` from `src/lib/session.ts` and `src/lib/permissions.ts`.
- Produces: `requestBook(bookId)` for members; `checkoutBorrowRequestAction(requestId)` requiring `loans:manage`; `withdrawBorrowRequestAction(requestId)` for the owner or `loans:manage`.

- [ ] **Step 1: Write the failing tests**

`a member can request a book and sees only their own requests`; `a member cannot check out a request`; `a member cannot withdraw another member's request`; `staff can check out and withdraw any request`; `an unauthenticated caller is rejected`.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run tests/borrow-request-actions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the actions**

Follow the existing `run(...)` wrapper and `revalidatePath` pattern from `src/lib/actions/loans.ts`. `requestBook` requires a signed-in member; `checkoutBorrowRequestAction` requires `authorize("loans:manage")`; `withdrawBorrowRequestAction` loads the request and requires owner-or-staff before calling the domain withdraw.

- [ ] **Step 4: Run the tests again**

Run: `npx vitest run tests/borrow-request-actions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/actions/borrow-requests.ts tests/borrow-request-actions.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: borrowing request actions with member and staff gates"
```

---

### Task 9: Member and staff interface

**Files:**
- Modify: `src/app/(app)/books/[id]/book-actions.tsx`, `src/app/(app)/loans/page.tsx`

**Interfaces:**
- Consumes: `requestBook`, `withdrawBorrowRequestAction`, `checkoutBorrowRequestAction`, `listMemberRequests`, `listPendingRequests`.
- Produces: a pending state on the book page; a Requests section in the member "mine" tab; a Pending requests section in the staff desk tab.

- [ ] **Step 1: Write the failing test**

Add a server-render test or extend the existing page tests asserting the desk renders a pending request row with Check out and Withdraw controls only while `status = pending`, and the member view renders only their own requests. If page-level rendering is not currently tested, add the smallest honest component test and say so in the report.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run` filtered to the new test
Expected: FAIL.

- [ ] **Step 3: Build the interface**

Book page: when the member has a pending request on the book, replace the borrow button with a pending state and a Withdraw action. Member "mine" tab: a Requests section showing status, requested days, claimed copy and a Withdraw button while pending; no due date before fulfilment. Staff desk tab: a Pending requests table with member, book, copy barcode, requested days, requested-at and time left, with Check out and Withdraw gated on `loans:manage` and `status = pending`. Keep the existing design language and responsive layout.

- [ ] **Step 4: Run the test and the full suite**

Run: `npx vitest run && npm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add "src/app/(app)/books/[id]/book-actions.tsx" "src/app/(app)/loans/page.tsx" tests
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "feat: borrowing request interface for members and staff"
```

---

### Task 10: Translations, notifications copy and documentation

**Files:**
- Modify: `src/i18n/messages/{en,fr,es,it}.ts`, `docs/DECISIONS.md`, `README.md`

**Interfaces:**
- Consumes: notification and activity keys used by Tasks 4–7.
- Produces: four-language parity for every new key; documentation of the workflow.

- [ ] **Step 1: Write the failing test**

Add to `tests/i18n.test.ts` an assertion that every new message key exists in all four dictionaries with matching placeholders, following the file's existing parity approach.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/i18n.test.ts`
Expected: FAIL, keys missing.

- [ ] **Step 3: Add the copy**

Add keys for the member-facing pending, fulfilled, withdrawn and expired states, the notification titles and bodies, and the activity message keys, in all four languages with identical placeholders. Update `DECISIONS.md` with the workflow decision and `README.md` with a short description of the request flow.

- [ ] **Step 4: Run full verification**

Run: `npm test && npm run typecheck && npm run lint && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add src/i18n/messages docs README.md tests/i18n.test.ts
git -c user.name="Suraj kshirsagar" -c user.email="surajakshirsagar@gmail.com" commit -m "docs: borrowing request copy and documentation"
```
