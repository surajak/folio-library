# Return requests: member asks, staff confirms

Date: 2026-12-22
Status: approved by the human partner in conversation

## Intent and why

Borrowing already works as a two-step handshake: a member creates a 30-minute
borrowing request that claims one copy, and a loan exists only when staff check
that request out. Returns are still one-step: any member can close their own
loan from the Loans page, and staff can check a book in by scanning it.

The library wants the same handshake on the way back. A member signals "I am
bringing this book to the desk now", staff confirm the physical return, and no
loan closes until staff say so. This keeps the desk in control of inventory and
gives the member a visible state instead of a silent self-service action.

The same change settles how a lost book is charged: staff marking a loan lost
must collect the overdue fine accrued so far **and** the lost-item fee, not just
the lost-item fee as today.

One reported defect is in scope: staff checking a book out to a member without a
member request is said not to work. The code path exists, so the work starts by
reproducing it in a test and fixing the cause.

## Goals

- A member can request the return of their own active loan. The request reserves
  nothing; it expires after 30 minutes.
- A loan closes only when staff confirm the return, by request, by barcode scan,
  or by any other staff desk path. Members can no longer self-return.
- Staff can return a book with no member request at all. No request is ever
  required for staff work.
- Overdue fines are computed at confirmation time, not at request time.
- Marking a loan lost charges the overdue fine accrued at that moment plus the
  lost-item fee.
- Requests expire lazily on every read and are swept by the existing daily cron,
  so a stale request can never be confirmed.
- All copy in English, French, Spanish and Italian in the same commit as the code
  that needs it.

## Non-goals

- No copy reservation, no inventory subtraction, no hold-queue promotion for a
  return request. Returning a book frees capacity; it never consumes it.
- No member self-return, no member "mark lost", no member-initiated fine waiver.
- No new paid or external notification provider. In-app notifications flow
  through the existing `notify` + email pipeline with dedupe keys.
- No change to the borrowing-request lifecycle shipped in `0008`.

## Constraints

- Additive migration only (`0009`). No destructive statements, no data rewrite of
  existing loans, holds, fines or borrow requests.
- Existing desk paths keep working: barcode check-in, `returnBook` for staff,
  `markLoanLost`.
- Every state change runs in a transaction that locks the book row, matching the
  borrowing paths, and uses conditional status updates to stay idempotent.
- Member-facing UI keeps the current Loans page and book page structure.

## Approaches considered

1. **New `return_requests` table, mirroring `borrow_requests`.** Chosen. Full
   audit trail, TTL, actor and close reason, same code shape as the borrowing
   side, no interference with the borrowing lifecycle.
2. **Reuse `borrow_requests` with a `kind` column.** Rejected. A borrow request
   claims a copy and a return request closes a loan; the columns, guards and side
   effects differ enough that one table would carry two half-used shapes.
3. **A status flag on `loans` (`return_requested_at`).** Rejected. No history, no
   close reason, no withdrawal record, and the TTL sweep would have to rewrite
   loan rows.

## Data model

New enum `return_request_status`: `pending`, `confirmed`, `withdrawn`, `expired`.

New table `return_requests`:

| column | type | notes |
| --- | --- | --- |
| `id` | uuid pk | `gen_random_uuid()` |
| `loan_id` | uuid not null | fk `loans.id`, cascade |
| `book_id` | uuid not null | fk `books.id`, cascade |
| `copy_id` | uuid not null | fk `copies.id`, cascade |
| `user_id` | uuid not null | fk `users.id`, cascade (borrower) |
| `status` | `return_request_status` not null | default `pending` |
| `requested_at` | timestamptz not null | default `now()` |
| `expires_at` | timestamptz not null | `requested_at + 30 min` |
| `closed_at` | timestamptz null | |
| `closed_by_id` | uuid null | fk `users.id`, set null |
| `close_reason` | text null | `time`, `loan_closed`, `lost` |

Indexes: `(loan_id, status)`, `(user_id, requested_at desc)`,
`(status, expires_at)`.

Partial unique index `return_requests_one_pending_per_loan_idx` on `loan_id`
where `status = 'pending'`, so two live requests can never exist for one loan.

New `notification_kind` values: `return_confirmed`, `return_withdrawn`,
`return_expired`. `return_requested` is not needed: staff read the desk queue.

## State machine

| From | To | Actor | Guard |
| --- | --- | --- | --- |
| — | `pending` | loan owner (member) | loan exists, not returned, not lost; no pending request for the loan |
| `pending` | `confirmed` | staff (`loans:manage`) | request live, loan still active; return effects applied in the same transaction |
| `pending` | `confirmed` | staff (`loans:manage`) via direct return, barcode check-in | no request needed; matching pending request closes as confirmed in the same transaction |
| `pending` | `withdrawn` | loan owner or staff | request still pending |
| `pending` | `expired` | system | `now >= expires_at` (`time`) |
| `pending` | `expired` | system or staff | loan already closed by another path (`loan_closed`) or marked lost (`lost`) |

## Flows

### Member requests a return

`createReturnRequest(db, { loanId, userId })`:

1. Transaction, lock the loan row.
2. Load the loan. Reject if missing, already returned, or copy lost.
3. Reject unless `loan.userId === userId`.
4. Reject if a `pending` return request exists for the loan.
5. Insert `pending` with `expiresAt = now + 30 min`.
6. Activity `loan.return.requested`.

No loan, fine, copy condition or hold state changes here.

### Staff confirms a pending request

`confirmReturnRequest(db, { requestId, actorId, condition? })`:

1. Transaction, lock the book row, then the request row, then the loan row, in
   that order (same order as the borrowing checkout, so the two paths cannot
   deadlock).
2. Request must exist, be `pending`, and be live. Otherwise
   `errors.requestExpired` / `errors.requestNotPending`.
3. Loan must still be active; otherwise close the request as `expired`
   (`loan_closed`) and fail.
4. Apply the return: `returnedAt = now`, staff-only condition update when given
   and different (existing rule), overdue fine computed at `now`, activity,
   `processHoldQueue`.
5. Conditional `pending -> confirmed` update with `closedById = actorId`.
6. Notification `return_confirmed` to the member, dedupe key
   `return_request:<id>:confirmed`.
7. Emails delivered after the response, as the other desk actions do.

### Staff returns directly, with or without a request

`returnLoan` keeps its behaviour and gains one step inside its existing
transaction: if a `pending` return request exists for the loan, close it as
`confirmed` with `closedById = actorId`. This covers `returnBook` and
`checkInByBarcode`, so scanning a barcode always works even when the member
never created a request.

### Withdraw

`withdrawReturnRequest(db, { requestId, actorId, isStaff })`: owner or staff,
transaction with book and request locks, conditional `pending -> withdrawn`,
activity, notification `return_withdrawn`.

### Expiry

- `isReturnRequestLive(request, now)` is `now < expiresAt`.
- Member list maps a lapsed pending row to `expired` for display, like the
  borrowing list; the stored row flips only in the sweep.
- `expireLapsedReturnRequests(db)` flips lapsed pending rows to `expired/time`.
- `cancelClosedLoanRequests(db)` flips pending rows whose loan is returned or
  whose copy is lost to `expired/loan_closed` or `expired/lost`.
- Both run from `/api/cron/daily` and lazily before list/confirm reads.

### Lost

`markLoanLost` stays staff-only. Changes inside its transaction:

1. If a `pending` return request exists for the loan, close it as
   `expired/lost`.
2. Charge the overdue fine accrued at `now` (`overdueFineCents(lib, dueAt, now)`),
   then the lost-item fee, as two fine rows with their own notifications.
3. Keep the rest: `returnedAt = now`, copy `lost`, activity, no hold promotion.

The member cannot mark a book lost from the UI; staff do it at the desk.

## Authorization

| Action | Who |
| --- | --- |
| `requestReturn` | signed-in owner of the active loan |
| `withdrawReturnRequest` | owner or `loans:manage` |
| `confirmReturnRequest` | `loans:manage` |
| `returnBook` (direct) | `loans:manage` only (member path removed) |
| `checkInBarcode` | `loans:manage` |
| `markLost` | `loans:manage` |

## Interface

- Book page, member with an active loan: `Request return`; while pending, a
  countdown line and `Withdraw request`. The `Return` control disappears for
  members. Staff keep the existing check-in control.
- Loans page, member view: a `Your return requests` list with status badges,
  countdown for pending, withdraw button. Existing loans and holds sections stay.
- Loans page, desk view: `Pending return requests` queue above the loans table,
  each row with title, member, barcode, expiry countdown, `Confirm return` and
  `Withdraw`. Condition capture stays on the existing barcode check-in control.
  The barcode check-in panel stays as it is.
- Copy: new keys in `en`, `fr`, `es`, `it` in the same commits as the code.

## Files

- `drizzle/0009_return_requests.sql`, `drizzle/meta/_journal.json`
- `src/lib/db/schema.ts`: enum, table, notification kinds
- `src/lib/return-requests.ts`: create, confirm, withdraw, lists, expiry sweep
- `src/lib/actions/return-requests.ts`: server actions with gates
- `src/lib/library.ts`: close request inside `returnLoan`/`markLoanLost`, lost
  fee change, staff checkout fix
- `src/lib/actions/loans.ts`: staff-only `returnBook`
- `src/app/(app)/books/[id]/book-actions.tsx` and `page.tsx`
- `src/app/(app)/loans/page.tsx`, plus `return-requests.tsx` desk/member pieces
- `src/app/api/cron/daily/route.ts`
- `src/i18n/messages/*.ts`, `src/i18n/stored.ts`
- Tests: `tests/return-requests.test.ts`, `tests/return-request-actions.test.ts`,
  `tests/library.test.ts` (lost fees, direct return closes request, staff
  checkout without request), `tests/daily-cron.test.ts`, `tests/migrations.test.ts`

## Staff checkout without a request (defect)

Reproduce first with a test: staff issues a free copy to a member who has no
borrowing request, on a book with no holds. If it fails, find the failing guard
and fix it there. The expected rule: staff and admin can always issue a free copy
to a member, with or without a member request; a pending borrowing request for
that member is fulfilled rather than blocking. The fix must not weaken member
eligibility checks (member role, loan limit, overdue, fines block, duplicate
loan) and must not steal a copy held for a ready hold.

## Open items settled as the builder's call

- Close reasons are stored as plain text with the three values above; no enum,
  matching `borrow_requests.close_reason`.
- `return_requests` uses `requested_at`/`expires_at` names rather than
  `created_at` to say what the row means.
- The desk queue is FIFO by `requested_at`; staff may act on any row.
- Return requests are not shown on the book page for staff; the desk queue on the
  Loans page is the single staff surface, matching how borrowing requests work.

## Risks

- Two staff clicking confirm at once: the conditional status update and the row
  lock make the second call fail cleanly with `errors.requestNotPending`.
- A direct return racing a confirm: both take the book lock first and both guard
  on the loan's `returnedAt`, so only one closes the loan.
- Lost fee change is a behaviour change for existing libraries; it is deliberate
  and documented in `docs/DECISIONS.md`.
- Partial unique index on `loan_id` needs the migration test to prove it rejects
  a second pending row.
