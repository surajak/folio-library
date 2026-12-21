# Staff-approved borrowing requests

Date: 2026-12-21
Status: approved design, not implemented
Builds on: branch `feature/google-auth`

## Intent and why

Today "Borrow for X days" issues a loan the instant a member clicks it (`src/lib/actions/loans.ts:32` → `src/lib/library.ts:378`). For a desk that wants to hand a book to a person standing in front of it, that is wrong: the loan should exist only when a staff member deliberately checks the book out. This design inserts a short-lived, staff-approved request between the member's intent and the loan.

The member is physically at the library when they request. The request is therefore not a queue position held for days; it is a 30-minute claim on one specific copy, alive only while staff can act on it.

## Goals

- A member's "Borrow" creates a pending request, never a loan.
- A loan is created only by an explicit staff Check out, or by the member actually borrowing the claimed copy.
- Direct staff issue without a request remains available and unchanged: a staff member may still check a book out to a member with no request, subject to the existing eligibility gate. The request workflow is additive, never a replacement.
- Staff can Check out or Withdraw a pending request from the existing Loans & Holds area.
- A request reserves one specific copy for at most 30 minutes, then closes.
- Requests close automatically when their copy is no longer available or the 30 minutes lapse.
- Eligibility is re-validated at checkout, not only at request time.
- Concurrent staff actions cannot double-issue a copy or double-fulfil a request.
- All member-visible outcomes and staff actions are auditable.
- Existing loans, holds, fines, renewals, check-in and availability keep working unchanged.

## Non-goals and anti-goals

- No multi-library behaviour. This is the single-library application.
- No new scheduled infrastructure beyond the existing daily cron.
- No external email provider or paid notification service.
- No member-facing due date or active loan before checkout.
- Anti-goals, any of which would make this a failure: a member issuing a book to themselves without staff; an expired or withdrawn request producing a loan; two loans from one checkout; a destructive migration; existing circulation behaviour regressing.

## Constraints

- Single library; one settings row (`getLibrarySettings`).
- Money is integer paise, rendered `en-IN`; not touched by this feature.
- Availability is computed as `totalCopies − activeLoans − readyHolds`; this feature adds one subtractor.
- The daily cron (`src/app/api/cron/daily/route.ts`) is the only scheduler; expiry must also be enforced lazily.
- Notifications use the dedupe-key mechanism; activity uses dot-namespaced keys with stored i18n.
- Migrations are additive; `0000`–`0007` are untouched.

## Approaches considered and decided

**Immediate loan with a post-hoc approval flag.** Rejected: the loan would exist, accrue due dates and fines, and block the member before approval, contradicting "must not see the book as an active loan".

**Reuse the holds table with a new status.** Rejected: holds auto-promote and carry pickup windows and queue semantics; a request needs a human decision and a 30-minute claim, and overloading `hold_status` would corrupt both features.

**A dedicated `borrow_requests` table with a claimed copy.** Chosen. It isolates the new lifecycle, leaves holds and loans untouched, and makes the 30-minute claim explicit in one column.

Decisions the human partner made, recorded as theirs: duration comes from the library settings loan period; the request reserves a copy for at most 30 minutes; the request lifetime IS that 30 minutes (the earlier 5-day expiry is dropped); a request is allowed only when at least one copy is available; it closes on no-copies-available, time lapse, or the member borrowing it; the next person in line is cancelled when the person in front takes the last copy.

Decisions that are mine, correctable: snapshot the loan period onto the request as `requestedDays`; claim a specific copy (first free by barcode); order the line by `createdAt` for display while allowing staff to act on any pending request; four statuses with a `closeReason`; lazy plus cron expiry; pending claims subtract from availability and hold promotion; member-only in-app notifications with the Loans page as staff awareness; new activity keys; additive migration.

## Current implementation analysis

- Member borrow control: `src/app/(app)/books/[id]/book-actions.tsx:119`, label from `bookActions.borrowFor` using `loanDays`; calls `borrowBook(bookId)`.
- Server action `borrowBook` (`src/lib/actions/loans.ts:32`): self-borrow needs no permission; borrowing for another member or by barcode needs `loans:manage`.
- Domain `borrowBook` (`src/lib/library.ts:378`): transaction, `lockBook` `SELECT … FOR UPDATE` on the book row; checks member role, duplicate active loan, `maxLoans`, overdue loans, fine block, then picks a free active copy and inserts a loan with `borrowedAt = now`, `dueAt = now + loanDays`.
- Loans table (`src/lib/db/schema.ts:151`): no status column; active means `returnedAt IS NULL`.
- Holds (`src/lib/db/schema.ts:178`): statuses waiting/ready/fulfilled/cancelled/expired; `processHoldQueue` (`library.ts:276`) expires ready holds and promotes waiting ones using `free = totalCopies − activeLoans − readyHolds`.
- Availability (`library.ts:83`): `available = max(0, totalCopies − activeLoans − readyHolds)`.
- Loans & Holds page (`src/app/(app)/loans/page.tsx`): staff "desk" tab with Active loans and Waitlists tables; member "mine" tab with loans, holds, fines, history.
- Renew (`library.ts:544`) and check-in (`library.ts:473`); check-in calls `processHoldQueue`.
- Eligibility lives entirely in `borrowBook`; there is no membership expiry, only `users.role`.
- Notifications (`src/lib/reminders.ts:25` `notify`, dedupe key unique + `ON CONFLICT DO NOTHING`); cron does hold expiry, reminders, emails, prune.
- Audit (`src/lib/db/schema.ts:254`): dot-namespaced action keys with `activityText` stored i18n.
- No existing request/approval state anywhere.

## Data model

New table `borrow_requests`:

| Column | Type | Notes |
|---|---|---|
| id | uuid PK | default random |
| bookId | uuid FK books cascade | |
| copyId | uuid FK copies cascade | the claimed copy |
| userId | uuid FK users cascade | the requesting member |
| requestedDays | integer not null | snapshot of `libraries.loanDays` at creation |
| status | enum not null default pending | pending, fulfilled, withdrawn, expired |
| createdAt | timestamptz not null default now | also the line order |
| expiresAt | timestamptz not null | `createdAt + 30 minutes` |
| closedById | uuid FK users set null | staff or member who closed it |
| closedAt | timestamptz nullable | |
| closeReason | text nullable | `time` or `copy_unavailable` when expired |

Indexes: `(bookId, status)` for the line and cancellation sweep; `(userId, status)` for the member view; `(copyId, status)` for release checks.

New enum `borrowRequestStatus`. No changes to `loans`, `holds`, `copies`, `fines`, `users` or `libraries`.

Availability becomes `totalCopies − activeLoans − readyHolds − pendingClaims`, where `pendingClaims` counts pending requests. `processHoldQueue`'s `free` uses the same figure so a pending request cannot be starved by, nor starve, the hold queue.

## State transitions

```
            staff Check out            ┌────────────
pending ──────────────────────────────▶ fulfilled
pending ── member borrows claimed copy ─▶ fulfilled
pending ── staff Withdraw ────────────▶ withdrawn
pending ── member Withdraw ───────────▶ withdrawn
pending ── 30 minutes lapse ──────────▶ expired (reason: time)
pending ── claimed copy no longer free ▶ expired (reason: copy_unavailable)
fulfilled / withdrawn / expired are terminal.
```

A pending request is treated as expired by any reader once `expiresAt` has passed, even before a sweep flips the row.

## End-to-end workflow

Member: opens an available book, sees "Borrow for {loanDays} days", clicks it. If a copy is claimable the server creates a pending request claiming it and returns "Request submitted — awaiting staff approval". The book does not appear as a loan and no due date exists. The member's Loans "mine" tab shows the request as Pending with a Withdraw button and a time-left hint.

Staff: the Loans desk tab shows a "Pending requests" section listing member, book, claimed copy barcode, requested days, requested-at and time left, ordered by `createdAt`. Check out re-validates and issues the loan; Withdraw closes it. After either, the request leaves the pending list and the member is notified.

Checkout in one transaction: lock the book row and the request row; require `status = pending` and `expiresAt > now`; require the claimed copy still free and not hold-bound; re-run every `borrowBook` eligibility check for the member; insert the loan with `borrowedAt = now`, `dueAt = now + requestedDays`, `issuedById = staff`; conditionally flip the request `pending → fulfilled`; write the activity row. The conditional flip makes a double click or two staff acting at once produce exactly one loan.

Member self-borrow: the existing `borrowBook`, when it issues a loan to a member who has a pending request on that book, uses the copy that request claims and closes that request as fulfilled in the same transaction. Preferring the claimed copy keeps the loan and the request pointing at the same physical item. This is my call.

Direct staff issue, unchanged: `borrowBook(bookId, forUserId, barcode)` (`src/lib/actions/loans.ts:32`, gated on `loans:manage` for another member or a barcode) still issues a loan with no request at all, subject to the same eligibility gate. This path is preserved exactly as it is today. When a staff member issues directly to a member who happens to have a pending request on that book, that request closes as fulfilled in the same transaction, so a member never holds a live request for a book they have already received.

## Design questions, answered

**A. Multiple pending requests.** A line forms per book, ordered by `createdAt`. Each pending request claims a distinct copy, so two requests can coexist only while two copies are claimable. When the last claimable copy is taken, every later request whose claim is gone closes as expired with reason `copy_unavailable` — this is the "next person in line is cancelled" rule, and it needs no separate queue logic. A single member may hold at most one pending request per book; a second request for the same book is refused while one is pending, which also removes duplicate-click ambiguity. This is my call.

**B. Availability and races.** A request reserves a specific copy at creation. Availability changes only for real loans, ready holds and pending claims. The checkout transaction locks the book row, so two staff cannot issue one copy; the conditional status flip prevents double fulfilment.

**C. Member cancellation.** Yes. A member may Withdraw their own pending request. Staff may Withdraw anyone's. Withdrawal releases the claim immediately.

**D. Eligibility.** Checked at creation only to decide whether a copy is claimable. The full gate — member role, no duplicate active loan, `maxLoans`, no overdue loans, fine block, copy availability — is re-run at checkout. There is no membership expiry in this codebase, so none is checked.

**E. Requested duration.** `requestedDays` snapshots `libraries.loanDays` at creation, so a settings change mid-request cannot alter an in-flight request. The due date begins at the actual checkout, never at request time.

**F. Staff interface.** No new module. The desk tab gains a Pending requests section above the waitlists; the member "mine" tab gains a Requests section. Actions are state-gated: pending shows Check out and Withdraw; fulfilled shows the resulting loan; withdrawn and expired show a closed badge with no actions. Renew and Check in are never shown for a request.

**G. Notifications.** Members receive in-app notifications for fulfilled, withdrawn and expired, via `notify` with dedupe keys. They then flow through the existing email delivery pipeline exactly like hold-ready and fine notifications: in-app always, emailed when email is configured, because `deliverPendingEmails` picks up any un-emailed notification. No new email kind or staff-facing email is introduced. This is my call.

**H. Expiry reliability.** Two layers. Lazy: any read, checkout or withdrawal treats a past-`expiresAt` pending request as expired, so correctness never depends on the scheduler. Cron: the daily job flips lapsed requests and releases claims so copies free up promptly and notifications fire even if nobody visits. The checkout transaction re-checks `expiresAt` inside its lock, so a checkout racing the expiry cannot win.

## Member and staff UI changes

Member book page: the borrow button's success message changes to a pending message; a pending request for the book replaces the borrow button with a "Request pending" state and a Withdraw action. Member Loans "mine": a Requests section showing status, requested days, claimed copy and time left; Withdraw while pending; a link to the resulting loan once fulfilled.

Staff desk: a Pending requests table with the columns above and Check out / Withdraw buttons gated on `loans:manage` and on `status = pending`. Wording distinguishes submitted, awaiting approval, checked out, withdrawn and expired; a member is never told they have borrowed a book before checkout.

## Authorization and concurrency

Members see and cancel only their own requests; the member view filters by `userId`. Check out and staff Withdraw require `loans:manage`. Expired, withdrawn and fulfilled requests cannot be checked out, enforced by the conditional update. All state changes run in transactions with row locks on the book and the request. No client-side check is trusted alone.

## Expiry and notifications

`expiresAt = createdAt + 30 minutes`, stored, never recomputed. Expiry is evaluated lazily everywhere and swept by cron. Notifications: `request.fulfilled`, `request.withdrawn`, `request.expired` as member notifications with dedupe keys `borrow_request:{id}:{status}`. Activity keys: `loan.request`, `loan.request.fulfilled`, `loan.request.withdrawn`, `loan.request.expired`, each with stored i18n and the acting user as actor.

## Migration and backward compatibility

One additive migration, `0008_borrow_requests.sql`: create the enum and table, create the three indexes. Nothing is dropped or altered. Existing loans, holds, fines and availability keep their current meaning; the availability formula gains one subtractor that is zero until requests exist, so behaviour is unchanged on an empty feature. Backward compatible: an old deployment ignoring the table still works.

## Test scenarios

Creation: allowed with a free copy; refused with none; refused when the only free copy is ready-hold-bound or already claimed; snapshot of `requestedDays`. Line: two requests on two copies coexist; a third is refused; taking the last copy expires the rest with reason `copy_unavailable`. Checkout: creates one loan dated from checkout with `requestedDays`; re-validates eligibility and fails on a blocked member; fails when the copy is gone; double checkout yields one loan; expired request cannot be checked out. Withdraw: member and staff paths release the claim; withdrawn cannot be checked out. Self-borrow closes the pending request. Expiry: lazy read treats lapsed as expired; cron sweep flips and notifies; a checkout racing expiry loses. Availability: pending claims subtract; hold promotion unaffected until claims resolve. Authorization: member cannot check out or see others' requests. Direct staff issue still works with no request and closes a pending request on the same book.

## Risks, trade-offs and unresolved

- A request whose claimed copy is lost but where another copy is free still expires rather than re-claiming; staff would Withdraw and the member re-requests. Chosen for simplicity; revisit if desks report friction.
- The time-left indicator is client-side against a server `expiresAt`; clock skew can mislead by seconds. Acceptable for a 30-minute window.
- Pending claims subtracting from hold promotion can delay a ready hold by up to 30 minutes in the worst case. Accepted: holds keep priority over borrowing, and the window is short.
- Staff acting out of line order is allowed; the display is ordered but the action is not restricted. Intended for a busy desk.
- Unresolved: whether a fulfilled request should be visible to the member in history indefinitely or pruned like notifications. Left to the builder within the existing prune conventions.

## Proposed implementation plan (task outline)

1. Migration `0008_borrow_requests.sql` plus schema and enums, with a migration test.
2. Domain module `src/lib/borrow-requests.ts`: create, claim computation, checkout, withdraw, lazy expiry, cancellation sweep; unit tests over the state machine.
3. Server actions and authorization gates; tests for member-vs-staff and state gating.
4. Availability and hold-queue subtractor; tests that pending claims affect both formulas.
5. Member UI: book page pending state, mine-tab Requests section, withdraw.
6. Staff UI: desk Pending requests section with checkout and withdraw.
7. Notifications and activity keys across the four languages; i18n parity test.
8. Cron sweep for expiry and notifications; cron test.
9. Hook self-borrow to close a pending request; test.
10. Documentation and final verification.

The detailed, test-first plan is produced by the writing-plans skill after this document is approved.

## What is left to the builder

Exact column nullability and index names following the existing schema style; the precise activity and notification message keys and their four-language copy; component layout within the existing desk and mine tabs; whether the time-left indicator is a countdown or a static "expires at" label; prune behaviour for closed requests.
