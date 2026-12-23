# Return Requests Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Members can ask staff to check a borrowed book back in with a 30-minute return request; staff confirm returns with or without a request; lost loans charge overdue plus lost-item fees; staff can always check a book out to a member without a member request.

**Architecture:** A new additive `return_requests` table mirrors `borrow_requests` with its own lifecycle module `src/lib/return-requests.ts`, server actions in `src/lib/actions/return-requests.ts`, and UI on the book page and Loans page. Existing staff return paths (`returnLoan`, `checkInByBarcode`, `markLoanLost`) gain same-transaction hooks that close a matching pending request. Member self-return is removed.

**Tech Stack:** Next.js 16 server actions, Drizzle ORM on Postgres (PGlite in tests), Vitest, four-locale message dictionaries.

**Spec:** `docs/superpowers/specs/2026-12-22-return-requests-design.md`

## Global Constraints

- Migration `0009` is additive only: no destructive statements, no rewrite of existing rows.
- State changes run inside a transaction that locks the book row first, then the request/loan row, using conditional `status = 'pending'` updates for idempotency.
- Return requests never reserve or subtract inventory and never promote the hold queue.
- Overdue fines are computed at staff confirmation/return time, never at request time.
- `markLoanLost` charges `overdueFineCents(lib, loan.dueAt, now)` plus `lib.lostItemFeeCents` as two fine rows.
- New message keys are added to `en`, `fr`, `es`, `it` in the same commit as the code that uses them.
- Only staff (`loans:manage`, i.e. admin or librarian) may confirm returns, check in, mark lost, or check out to a member. Members may only create and withdraw their own pending return requests.
- Additive only: existing borrowing request behaviour and its tests must keep passing.
- Verification commands: `npx vitest run <file>`, `npm test`, `npm run typecheck`, `npm run lint`, `npm run build`.

## Review Focus

- Two staff confirming the same pending request at the same moment: exactly one return and one fine set, the second gets `errors.returnRequestNotPending`.
- A direct staff return or barcode scan while a request is pending: loan closes once and the pending request is `confirmed` in the same transaction, never left `pending`.
- Marking lost while a request is pending: request closes as `expired` with `close_reason = 'lost'`, and fines are overdue fee plus lost fee, each once.
- A member calling `returnBook` or `confirmReturnRequestAction` directly: rejected, no loan change.
- A lapsed request (past `expiresAt`) before any sweep: cannot be confirmed, lists hide it as pending, member sees `expired`.
- Staff issuing to a member with no request and no pending claim: succeeds and creates a loan with the library loan period.
- Requesting a return on someone else's loan, a returned loan, or twice for the same loan: rejected.
- Fine recomputation at confirmation time: a book overdue when the request was created but returned later is charged for the overdue days at confirmation.

---

### Task 1: Migration and schema

**Files:**
- Create: `drizzle/0009_return_requests.sql`
- Modify: `drizzle/meta/_journal.json`
- Modify: `src/lib/db/schema.ts`
- Test: `tests/migrations.test.ts`

**Interfaces:**
- Consumes: existing `loans`, `books`, `copies`, `users`, `notification_kind` enum.
- Produces:
  - `returnRequestStatusEnum` pgEnum `"return_request_status"` with `pending`, `confirmed`, `withdrawn`, `expired`.
  - `returnRequests` pgTable `"return_requests"` with columns `id`, `loanId`, `bookId`, `copyId`, `userId`, `status`, `requestedAt`, `expiresAt`, `closedAt`, `closedById`, `closeReason`.
  - `notificationKindEnum` gains `return_confirmed`, `return_withdrawn`, `return_expired`.
  - Type exports `ReturnRequest = typeof returnRequests.$inferSelect`.

- [ ] **Step 1: Write the migration SQL**

`drizzle/0009_return_requests.sql`:

```sql
CREATE TYPE "public"."return_request_status" AS ENUM('pending', 'confirmed', 'withdrawn', 'expired');--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'return_confirmed';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'return_withdrawn';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'return_expired';--> statement-breakpoint
CREATE TABLE "return_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"loan_id" uuid NOT NULL,
	"book_id" uuid NOT NULL,
	"copy_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "return_request_status" DEFAULT 'pending' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by_id" uuid,
	"close_reason" text
);
--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_loan_id_loans_id_fk" FOREIGN KEY ("loan_id") REFERENCES "public"."loans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_copy_id_copies_id_fk" FOREIGN KEY ("copy_id") REFERENCES "public"."copies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_closed_by_id_users_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "return_requests_loan_status_idx" ON "return_requests" USING btree ("loan_id","status");--> statement-breakpoint
CREATE INDEX "return_requests_user_requested_idx" ON "return_requests" USING btree ("user_id","requested_at" DESC);--> statement-breakpoint
CREATE INDEX "return_requests_status_expires_idx" ON "return_requests" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "return_requests_one_pending_per_loan_idx" ON "return_requests" USING btree ("loan_id") WHERE "status" = 'pending';
```

- [ ] **Step 2: Add the journal entry**

Append to `entries` in `drizzle/meta/_journal.json` after the `0008_borrow_requests` entry:

```json
    {
      "idx": 9,
      "version": "7",
      "when": 1797839156744,
      "tag": "0009_return_requests",
      "breakpoints": true
    }
```

- [ ] **Step 3: Add schema in `src/lib/db/schema.ts`**

After `borrowRequests` and before `fines`:

```ts
export const returnRequestStatus = pgEnum("return_request_status", [
  "pending",
  "confirmed",
  "withdrawn",
  "expired",
]);

export const returnRequests = pgTable(
  "return_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    loanId: uuid("loan_id")
      .notNull()
      .references(() => loans.id, { onDelete: "cascade" }),
    bookId: uuid("book_id")
      .notNull()
      .references(() => books.id, { onDelete: "cascade" }),
    copyId: uuid("copy_id")
      .notNull()
      .references(() => copies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: returnRequestStatus("status").notNull().default("pending"),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedById: uuid("closed_by_id").references(() => users.id, { onDelete: "set null" }),
    closeReason: text("close_reason"),
  },
  (t) => [
    index("return_requests_loan_status_idx").on(t.loanId, t.status),
    index("return_requests_user_requested_idx").on(t.userId, t.requestedAt),
    index("return_requests_status_expires_idx").on(t.status, t.expiresAt),
    uniqueIndex("return_requests_one_pending_per_loan_idx").on(t.loanId).where(sql`${t.status} = 'pending'`),
  ],
);
```

Add `"return_confirmed"`, `"return_withdrawn"`, `"return_expired"` to `notificationKindEnum` and `ReturnRequest` to the inferred type exports. Import `uniqueIndex` if not already imported.

- [ ] **Step 4: Add migration test to `tests/migrations.test.ts`**

```ts
it("0009 adds return requests without changing existing tables", async () => {
  const db = new PGlite();
  for (const file of files) await run(db, file);
  const one = async <T,>(q: string) => (await db.query<T>(q)).rows;

  const columns = await one<{ column_name: string }>(
    `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'return_requests' order by column_name`,
  );
  expect(columns.map((c) => c.column_name)).toEqual([
    "book_id", "close_reason", "closed_at", "closed_by_id", "copy_id",
    "expires_at", "id", "loan_id", "requested_at", "status", "user_id",
  ]);

  const statusValues = await one<{ enumlabel: string }>(
    `select enumlabel from pg_enum join pg_type on pg_enum.enumtypid = pg_type.oid where pg_type.typname = 'return_request_status' order by enumsortorder`,
  );
  expect(statusValues.map((v) => v.enumlabel)).toEqual(["pending", "confirmed", "withdrawn", "expired"]);

  const kinds = await one<{ enumlabel: string }>(
    `select enumlabel from pg_enum join pg_type on pg_enum.enumtypid = pg_type.oid where pg_type.typname = 'notification_kind' order by enumsortorder`,
  );
  expect(kinds.map((k) => k.enumlabel).slice(-3)).toEqual(["return_confirmed", "return_withdrawn", "return_expired"]);

  // The partial unique index refuses a second pending request for one loan.
  const [{ id: userId }] = await one<{ id: string }>(`insert into users (email, name) values ('r@test.local', 'R') returning id`);
  const [{ id: bookId }] = await one<{ id: string }>(`insert into books (title, author) values ('T', 'A') returning id`);
  const [{ id: copyId }] = await one<{ id: string }>(`insert into copies (book_id, barcode) values ('${bookId}', 'B1') returning id`);
  const [{ id: loanId }] = await one<{ id: string }>(`insert into loans (book_id, copy_id, user_id, due_at) values ('${bookId}', '${copyId}', '${userId}', now()) returning id`);
  await db.exec(`insert into return_requests (loan_id, book_id, copy_id, user_id, expires_at) values ('${loanId}', '${bookId}', '${copyId}', '${userId}', now())`);
  await expect(
    db.exec(`insert into return_requests (loan_id, book_id, copy_id, user_id, expires_at) values ('${loanId}', '${bookId}', '${copyId}', '${userId}', now())`),
  ).rejects.toThrow();

  await db.close();
});
```

- [ ] **Step 5: Run the migration test**

Run: `npx vitest run tests/migrations.test.ts`
Expected: all tests pass.

- [ ] **Step 6: Commit**

```bash
git add drizzle/0009_return_requests.sql drizzle/meta/_journal.json src/lib/db/schema.ts tests/migrations.test.ts
git commit -m "feat: add return_requests table and migration"
```

---

### Task 2: Create, list and withdraw return requests

**Files:**
- Create: `src/lib/return-requests.ts`
- Test: `tests/return-requests.test.ts`

**Interfaces:**
- Consumes: `returnRequests`, `loans`, `copies`, `books`, `users`; `LibraryError`; `notify`, `activityText`, `stored`, `getLibrarySettings`.
- Produces:
  - `RETURN_REQUEST_TTL_MS = 30 * 60 * 1000`
  - `ReturnRequestView = { id; loanId; title; barcode; memberName; status; requestedAt; expiresAt }`
  - `isReturnRequestLive(request: Pick<ReturnRequest, "expiresAt">, now: Date): boolean`
  - `createReturnRequest(db: DB, input: { loanId: string; userId: string }): Promise<ReturnRequest>`
  - `listPendingReturnRequests(db: DB): Promise<ReturnRequestView[]>`
  - `listMemberReturnRequests(db: DB, userId: string): Promise<ReturnRequestView[]>`
  - `withdrawReturnRequest(db: DB, input: { requestId: string; actorId: string; isStaff: boolean }): Promise<void>`

- [ ] **Step 1: Write failing tests**

Create `tests/return-requests.test.ts` with `tests/helpers/db` setup mirroring `tests/borrow-requests.test.ts` (`createTestDb`, `resetDb`, `makeLibrary`, `makeUser`, `makeBook`, `makeLoan`). Tests:

1. "creates a pending request for the member's own active loan" — `makeLoan`, call `createReturnRequest`, expect `status: "pending"`, `loanId`, `bookId`, `copyId`, `userId`, `expiresAt - requestedAt === RETURN_REQUEST_TTL_MS`, no row in `loans` changed (`returnedAt` null).
2. "refuses a second pending request for the same loan" — first succeeds, second rejects; one row total.
3. "refuses a loan owned by another member" — call with other user id; rejects `LibraryError` with `key: "errors.returnOwn"`; no row.
4. "refuses a returned loan" — set `returnedAt` on loan; rejects; no row.
5. "refuses a lost loan" — set `copies.status = "lost"`; rejects; no row.
6. "lapsed request reads as expired in the member list and is hidden from staff" — insert pending with `expiresAt` in past; `listMemberReturnRequests` returns `status: "expired"`; `listPendingReturnRequests` returns `[]`; stored row still `pending`.
7. "live request appears in both lists with member name and book title" — pending future row; both lists contain it with `memberName` and `title`.
8. "owner withdraws own pending request" — status becomes `withdrawn`, `closedById`, `closedAt`; activity `loan.return.withdrawn`; notification `return_withdrawn` dedupe `return_request:<id>:withdrawn`.
9. "staff withdraws another member's pending request; another member cannot" — staff call succeeds; non-owner non-staff rejects `errors.noPermission`; second withdraw rejects `errors.returnRequestNotPending`.

- [ ] **Step 2: Run the tests to verify failure**

Run: `npx vitest run tests/return-requests.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement create/list/live/withdraw**

In `src/lib/return-requests.ts`:
- `createReturnRequest`: `db.transaction`, lock book row first (`select b.id, b.title from books b join loans l on l.book_id = b.id where l.id = ${loanId} for update`), then load loan `for("update")` with `copy`. Reject missing -> `errors.loanNotFound`; `returnedAt` -> `errors.loanAlreadyReturned`; copy status `"lost"` -> `errors.loanLost`; `loan.userId !== input.userId` -> `errors.returnOwn`; existing pending request for loan -> `errors.returnRequestPending`. Insert `returnRequests` with `now`, `expiresAt = now + RETURN_REQUEST_TTL_MS`; activity `loan.return.requested` with `activityText("activity.returnRequested", { member, title, barcode })`. Return row.
- `isReturnRequestLive(request, now)` = `now.getTime() < request.expiresAt.getTime()`.
- `listPendingReturnRequests`: select `requestView` where `status = 'pending'` and `expiresAt > now`, ordered by `requestedAt` asc, joined to `books`, `copies`, `users`.
- `listMemberReturnRequests`: rows for `userId` ordered `requestedAt` desc, mapping lapsed `pending` to `{ ...row, status: "expired" as const }` without writing.
- `withdrawReturnRequest`: tx, lock book then request `for("update")`; missing -> `errors.returnRequestNotFound`; not pending -> `errors.returnRequestNotPending`; non-staff non-owner -> `errors.noPermission`; conditional update `pending -> withdrawn` with `closedById`, `closedAt`; activity `loan.return.withdrawn`; `notify` kind `return_withdrawn`, dedupe `return_request:${id}:withdrawn`, href `/loans?view=mine`.

Add message keys to all four dictionaries: `errors.returnOwn` (reuse existing key if present, otherwise add), `errors.loanAlreadyReturned`, `errors.loanLost`, `errors.returnRequestNotFound`, `errors.returnRequestNotPending`, `errors.returnRequestExpired`, `errors.returnRequestPending`, `activity.returnRequested`, `activity.returnWithdrawn`, `notify.returnWithdrawn.title`, `notify.returnWithdrawn.body`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run tests/return-requests.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/return-requests.ts tests/return-requests.test.ts src/i18n/messages
git commit -m "feat: create and withdraw borrowing return requests"
```

---

### Task 3: Confirm, expire, sweep the daily cron

**Files:**
- Modify: `src/lib/return-requests.ts`
- Modify: `src/app/api/cron/daily/route.ts`
- Test: `tests/return-requests.test.ts`
- Test: `tests/daily-cron.test.ts`

**Interfaces:**
- Consumes: Task 2 exports; `returnLoan` effects not imported; `processHoldQueue`/`chargeFine` live in `library.ts` — the confirm path calls `returnLoan` itself (Task 5 makes it close the request) or duplicates effects? Decision: confirm calls the shared return-effects helper exported by Task 5. To keep Task 3 independently testable, Task 3 adds the request-state half and Task 5 wires the effects. Tests for Task 3 assert request state only; Task 5 tests full loan effects.
- Produces:
  - `confirmReturnRequest(db: DB, input: { requestId: string; actorId: string }): Promise<{ request: ReturnRequest; title: string; barcode: string; memberName: string }>`
  - `expireLapsedReturnRequests(db: DB): Promise<number>`
  - `cancelClosedLoanReturnRequests(db: DB): Promise<number>`

- [ ] **Step 1: Write failing tests**

In `tests/return-requests.test.ts`:

1. "confirming marks a live pending request confirmed and records the actor" — call `confirmReturnRequest`, assert status `confirmed`, `closedById = librarian.id`, `closedAt` set, activity `loan.return.confirmed`, notification `return_confirmed` dedupe `return_request:<id>:confirmed`.
2. "a lapsed request cannot be confirmed and stays untouched until sweep" — pending with past `expiresAt`; `confirmReturnRequest` rejects `errors.returnRequestExpired`; row still `pending`.
3. "a second confirm is rejected" — first succeeds, second rejects `errors.returnRequestNotPending`.
4. "expire sweep flips lapsed pending rows once and notifies once" — insert lapsed pending, call `expireLapsedReturnRequests`, expect `1`, status `expired`, `closeReason: "time"`, activity `loan.return.expired`, notification `return_expired` dedupe `return_request:<id>:expired`; second call returns `0` and notification count stays 1.
5. "closed-loan sweep cancels pending rows for returned loans" — loan with `returnedAt` set and pending request; `cancelClosedLoanReturnRequests` returns `1`, status `expired`, `closeReason: "loan_closed"`; a pending row on an active loan stays pending.

In `tests/daily-cron.test.ts`: add a test "expires return requests in the daily job" that creates a lapsed pending return request, calls `GET` with the cron secret, asserts `body.expiredReturnRequests === 1` and row `expired`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run tests/return-requests.test.ts tests/daily-cron.test.ts`
Expected: FAIL (`confirmReturnRequest` not exported).

- [ ] **Step 3: Implement confirm/sweeps and cron wiring**

In `src/lib/return-requests.ts`:
- `confirmReturnRequest`: transaction; resolve `bookId` from the request, lock book `for update`, load request `for update`. Missing -> `errors.returnRequestNotFound`; not pending -> `errors.returnRequestNotPending`; `!isReturnRequestLive` -> `errors.returnRequestExpired`. Conditional update `pending -> confirmed`, `closedById`, `closedAt`. Insert activity `loan.return.confirmed` (`activity.returnConfirmed` params `member` = actor name/email, `borrower` = member name, `title`, `barcode`). `notify` kind `return_confirmed`, dedupe `return_request:${id}:confirmed`, href `/loans?view=mine`. Return row + title/barcode/memberName. (Task 5 moves the loan-effects call before the state flip.)
- `expireLapsedReturnRequests`: query pending with `expiresAt <= now`; for each, per-row tx, lock request, re-check pending and lapsed, flip `expired` `closeReason: "time"`, activity `loan.return.expired`, notify `return_expired` dedupe `return_request:${id}:expired`. Return count.
- `cancelClosedLoanReturnRequests`: query pending requests joined to loans where `loans.returnedAt is not null` or `copies.status = 'lost'`; per-row tx, lock book then request; re-check; flip `expired` with `closeReason` `"lost"` if copy `lost` else `"loan_closed"`; same activity/notify pattern. Return count.
- In `src/app/api/cron/daily/route.ts`: call both after `cancelOrphanedRequests` and add `result.expiredReturnRequests` and `result.cancelledReturnRequests`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run tests/return-requests.test.ts tests/daily-cron.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/return-requests.ts tests/return-requests.test.ts tests/daily-cron.test.ts src/app/api/cron/daily/route.ts src/i18n/messages
git commit -m "feat: confirm and expire return requests, sweep in the daily cron"
```

---

### Task 4: Server actions and authorization

**Files:**
- Create: `src/lib/actions/return-requests.ts`
- Test: `tests/return-request-actions.test.ts`

**Interfaces:**
- Consumes: `createReturnRequest`, `confirmReturnRequest`, `withdrawReturnRequest`; `authorize`, `can`, `run`, `getDb`, `getI18n`, `revalidatePath`.
- Produces:
  - `requestReturn(loanId: string)` — signed-in user; creates for `user.id`.
  - `confirmReturnRequestAction(requestId: string)` — `authorize("loans:manage")`.
  - `withdrawReturnRequestAction(requestId: string)` — signed-in user; `isStaff: can(user.role, "loans:manage")`.

- [ ] **Step 1: Write failing tests**

Create `tests/return-request-actions.test.ts` mirroring `tests/borrow-request-actions.test.ts` (mock `@/lib/db/client`, `@/i18n/server` with `t` and `tk`, `next/cache`, `@/auth`; sign in via mocked `auth`). Tests:

1. "a member can request a return for their own loan" — `makeLoan`; `requestReturn(loan.id)` returns `{ ok: true }`; row `pending`, `userId = member.id`.
2. "a member cannot request a return for another member's loan" — other member signs in; `ok: false`, no row.
3. "a member cannot confirm a return request" — `confirmReturnRequestAction`; `ok: false`, `error: "errors.noPermission"` (or action error key), request still `pending`.
4. "staff confirm a return request" — librarian signs in; `confirmReturnRequestAction`; `ok: true`, status `confirmed`.
5. "staff can withdraw any request; another member cannot withdraw" — both assertions in one test.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run tests/return-request-actions.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement the server actions**

`src/lib/actions/return-requests.ts`, same shape as `src/lib/actions/borrow-requests.ts`:

```ts
"use server";
// requestReturn -> authorize() -> createReturnRequest(db, { loanId, userId: user.id }) -> revalidatePath -> t("actions.returnRequested")
// confirmReturnRequestAction -> authorize("loans:manage") -> confirmReturnRequest(db, { requestId, actorId: user.id }) -> revalidatePath -> t("actions.returnRequestConfirmed", { title, barcode, member })
// withdrawReturnRequestAction -> authorize() -> withdrawReturnRequest(db, { requestId, actorId: user.id, isStaff: can(user.role, "loans:manage") }) -> revalidatePath -> t("actions.returnRequestWithdrawn")
```

Add `actions.returnRequested`, `actions.returnRequestConfirmed`, `actions.returnRequestWithdrawn` and `notify.returnConfirmed.title/body`, `activity.returnConfirmed`, `activity.returnExpired` to all four dictionaries.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npx vitest run tests/return-request-actions.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/actions/return-requests.ts tests/return-request-actions.test.ts src/i18n/messages
git commit -m "feat: server actions for return requests with member and staff gates"
```

---

### Task 5: Wire existing return paths, make member self-return impossible

**Files:**
- Modify: `src/lib/library.ts`
- Modify: `src/lib/actions/loans.ts`
- Modify: `src/lib/return-requests.ts`
- Test: `tests/library.test.ts`
- Test: `tests/return-request-actions.test.ts`

**Interfaces:**
- Consumes: `closeReturnRequestForLoan` helper exported from `src/lib/return-requests.ts`.
- Produces:
  - `closeReturnRequestForLoan(db: Executor, input: { loanId: string; status: "confirmed" | "expired"; actorId: string | null; reason: "loan_closed" | "lost" | null }): Promise<boolean>` — locks the request row, conditional `pending -> status`, writes activity and notification; used by `returnLoan`, `markLoanLost`, and confirm.
  - `returnLoan` now locks the loan `for("update")` after `lockBook` and closes a pending return request as `confirmed` in its transaction.
  - `returnBook` action requires `loans:manage` (no member path).

- [ ] **Step 1: Write failing tests**

`tests/library.test.ts`:
1. "returnLoan closes a pending return request as confirmed" — pending request via `createReturnRequest`; call `returnLoan({ loanId, actorId: librarian.id, isStaff: true })`; request `confirmed`, loan `returnedAt` set; second `returnLoan` rejects `errors.alreadyReturned`.
2. "checkInByBarcode closes a pending return request as confirmed" — pending request; `checkInByBarcode({ barcode, actorId: librarian.id })`; request `confirmed`.
3. "member self-return is refused by the returnBook action" — `tests/return-request-actions.test.ts`: member calls `returnBook(loan.id)`; `ok: false`; loan still active.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run tests/library.test.ts tests/return-request-actions.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

- Export `closeReturnRequestForLoan` from `src/lib/return-requests.ts`; keep activity/notification keys for both `confirmed` and `expired`. For `confirmed`, notify `return_confirmed`; for `expired` with `loan_closed`/`lost`, notify `return_expired` dedupe `return_request:<id>:expired`.
- In `returnLoan` (`src/lib/library.ts`): after `lockBook`, re-read the loan with `for("update")`; reject `errors.loanNotFound` / `errors.alreadyReturned` before effects; after the effects and activity insert, call `closeReturnRequestForLoan(tx, { loanId, status: "confirmed", actorId, reason: null })`.
- In `confirmReturnRequest` (`src/lib/return-requests.ts`): move the loan-effects into the same transaction rather than calling `returnLoan` (nested transaction). Extract a shared `applyReturn(tx, loan, lib, { actorId, condition })` helper in `library.ts` exported for `return-requests.ts`, used by both `returnLoan` and `confirmReturnRequest`. `confirmReturnRequest` validates the loan is active, then `applyReturn`, then flips the request.
- `markLoanLost` (Task 6 does the fee change): add `closeReturnRequestForLoan(tx, { loanId, status: "expired", actorId, reason: "lost" })`.
- `returnBook` in `src/lib/actions/loans.ts`: `const user = await authorize("loans:manage");` and call `returnLoan({ loanId, actorId: user.id, isStaff: true, condition: condition.parse(copyCondition) })`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run tests/library.test.ts tests/return-request-actions.test.ts tests/return-requests.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/library.ts src/lib/return-requests.ts src/lib/actions/loans.ts tests
git commit -m "feat: staff returns close pending return requests; members cannot self-return"
```

---

### Task 6: Mark lost closes request and charges overdue plus lost fee

**Files:**
- Modify: `src/lib/library.ts`
- Modify: `src/lib/actions/loans.ts`
- Test: `tests/library.test.ts`

**Interfaces:**
- Consumes: `applyReturn` not used for lost; `overdueFineCents(lib, dueAt, now)` already in `library.ts`; `chargeFine`.
- Produces: `markLoanLost` returns `{ title, barcode, feeCents, overdueCents, currency }` where `feeCents = lostItemFeeCents + overdueCents` actually charged; pending return request closed as `expired/lost` in the same tx.

- [ ] **Step 1: Write failing tests in `tests/library.test.ts`**

1. "marking a lost loan charges overdue fine plus lost-item fee and closes a pending return request" — create a loan 5 days overdue (`makeLoan(db, book.id, member.id, -5)`), create pending return request; `markLoanLost`; assert two `fines` rows: one `reason: "overdue"` equal to `overdueFineCents(lib, dueAt, now)` and one `reason: "lost"` equal to `lib.lostItemFeeCents`; `res.feeCents === sum`, `res.overdueCents === overdue`; request `expired`, `closeReason: "lost"`; copy `lost`; loan `returnedAt` set.
2. "marking a lost loan on time charges only the lost-item fee" — due in future; one fine `reason: "lost"`, `overdueCents === 0`.
3. "marking a lost loan with fines off charges nothing" — set `finePerDayCents: 0` and `lostItemFeeCents: 0`; no fines; request still closed as `expired/lost`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run tests/library.test.ts`
Expected: FAIL (feeCents equals lost fee only; request still pending).

- [ ] **Step 3: Implement**

In `markLoanLost`:
- Lock loan row `for("update")` after `lockBook` (or query with `for("update")`).
- Compute `now`, `overdueCents = overdueFineCents(lib, loan.dueAt, now)`; call `chargeFine` for overdue (reason `"overdue"`, note null, `dedupeKey` unique per fine id as today, `about` `notify.fine.aboutLate` with title) and then for lost (`reason: "lost"`, note barcode, `about` `notify.fine.aboutLost`).
- Close pending return request with `closeReturnRequestForLoan(tx, { loanId, status: "expired", actorId, reason: "lost" })`.
- Activity message: keep `activity.lostFee`/`activity.lost`, `amount` = total charged.
- Update `markLost` action message to show total (existing `actions.markedLostFee` with `feeCents`).

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run tests/library.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/library.ts src/lib/actions/loans.ts tests/library.test.ts
git commit -m "feat: lost loans charge overdue plus lost-item fee and close return requests"
```

---

### Task 7: Fix staff checkout to a member without a request

**Files:**
- Modify: `src/lib/library.ts` (or `src/lib/actions/loans.ts`, wherever the failing guard is)
- Test: `tests/library.test.ts`
- Test: `tests/loan-actions.test.ts` (new, if the defect is in the action layer)

**Interfaces:**
- Consumes: existing `borrowBook({ bookId, userId, actorId, barcode })`, `borrowBook` server action.
- Produces: no signature change; behavior guarantee: staff/admin can issue a free copy to any eligible member with no pending borrow request on the book.

- [ ] **Step 1: Write the failing reproduction**

In `tests/library.test.ts`:
1. "staff can check out a free copy to a member with no request" — librarian (`actorId = librarian.id`) calls `borrowBook({ bookId, userId: member.id, actorId: librarian.id })`; expect a loan with `issuedById = librarian.id`, `dueAt - borrowedAt = lib.loanDays * DAY`, no `borrow_requests` row.
2. "staff can check out a book to a member with a ready hold for that member" — ready hold owned by the member; succeeds and marks the hold fulfilled.
3. "staff checkout refuses when all copies are free but reserved for another member's ready hold" — ready hold for another member, one free copy; rejects `errors.reservedForOthers`.

Run: `npx vitest run tests/library.test.ts -t "staff can check out"`.
Expected: confirm whether reproduction fails. If tests 1–3 already pass, the defect is in the action or UI layer: add `tests/loan-actions.test.ts` mirroring the action test setup with `borrowBook(bookId, memberId)` signed in as librarian, assert `ok: true` and a loan row. Record the actual failing step here before editing source.

- [ ] **Step 2: Fix the guard that fails**

Likely candidates if failing:
- `src/lib/actions/loans.ts`: permission gate on `(targetId !== user.id || barcode) && !can(user.role, "loans:manage")` — keep; staff must pass `forUserId`.
- `src/lib/library.ts` `borrowBook`: a copy claimed by another member's pending borrow request must not be handed to a different member when no unclaimed copy exists; exclude copies claimed by other users' live pending borrow requests from the staff choice (`not exists (select 1 from borrow_requests r where r.copy_id = copies.id and r.status = 'pending' and r.user_id <> target)`), while still honouring the target member's own pending claim first.
- UI: `LendDialog` button must be enabled for staff regardless of `available` count, and must not be hidden when the book is fully loaned if any copy is free on the shelf. Verify `freeCopies` prop and `disabled` prop on the dialog.

Write the minimal fix in the layer the failing test points to.

- [ ] **Step 3: Run tests to verify pass**

Run: `npx vitest run tests/library.test.ts tests/loan-actions.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/lib tests
git commit -m "fix: staff can check out a book to a member without a member request"
```

---

### Task 8: Member and staff interface

**Files:**
- Create: `src/app/(app)/loans/pending-return-requests.tsx`
- Modify: `src/app/(app)/loans/page.tsx`
- Modify: `src/app/(app)/books/[id]/book-actions.tsx`
- Modify: `src/app/(app)/books/[id]/page.tsx`
- Create: `src/app/(app)/loans/my-return-requests.tsx`
- Modify: `src/i18n/messages/{en,fr,es,it}.ts`

**Interfaces:**
- Consumes: `listPendingReturnRequests`, `listMemberReturnRequests`, `requestReturn`, `confirmReturnRequestAction`, `withdrawReturnRequestAction`, `relative` from `useI18n()`.
- Produces:
  - `PendingReturnRequests({ requests }: { requests: ReturnRequestView[] })` — staff queue; row shows title, member, barcode, expiry countdown, `Confirm return` and `Withdraw` buttons; renders `null` when empty.
  - `MyReturnRequests({ requests }: { requests: ReturnRequestView[] })` — member list with status badges; pending rows show countdown + withdraw button; `null` when empty.
  - `BookActions` prop `myReturnRequest: { id: string; expiresAt: string } | null` and `myLoan` stays for due date; active-loan branch replaces the member `CheckInButton label={return}` with a `Request return` button or the pending state + `Withdraw return request`.

- [ ] **Step 1: Add message keys to all four dictionaries**

`bookActions`:
- `requestReturn`: "Request return"
- `returnPending`: "Return pending — bring the book to the desk ({when})."
- `withdrawReturn`: "Withdraw return request"

`loansPage`:
- `pendingReturns`: "Pending return requests"
- `myReturnRequests`: "Your return requests"
- `confirmReturn`: "Confirm return"
- `returnRequestPending`: "Pending"
- `returnRequestConfirmed`: "Returned"
- `returnRequestWithdrawn`: "Withdrawn"
- `returnRequestExpired`: "Expired"
- `returnExpiresIn`: "Expires {when}"

Translate each for `fr`, `es`, `it`.

- [ ] **Step 2: Implement the client components**

Follow the existing `pending-requests.tsx` and `my-requests.tsx` patterns (useTransition, toast success/error, `Loader2` spinner, `useI18n`).

- [ ] **Step 3: Wire the Loans page**

- Staff view: add `listPendingReturnRequests(db)` to the `Promise.all`, render `<PendingReturnRequests requests={pendingReturnRequests} />` above the desk check-in panel, keep `DeskCheckIn` and the loans table unchanged.
- Member view: add `listMemberReturnRequests(db, user.id)` to the `Promise.all`; build `pendingByLoan` for active loans; in each loan card replace `CheckInButton loanId={l.id} label={t("bookActions.return")}` with a `ReturnRequestControl` (exported from `book-actions.tsx` or a small client component) that shows `Request return` or pending countdown + `Withdraw return request`. Keep `RenewButton`. Render `<MyReturnRequests requests={myReturnRequests} />` near `MyRequests`; remove `CheckInButton`/`Return` from member surfaces.

- [ ] **Step 4: Wire the book page**

`src/app/(app)/books/[id]/page.tsx`: query the member's live pending return request for `myLoan` (`returnRequests` where `loanId = myLoan.id`, `userId = user.id`, `status = 'pending'`, `expiresAt > now`), pass `myReturnRequest` to `BookActions`. In `book-actions.tsx`, the `myLoan` branch shows the request control instead of `returnBook`.

- [ ] **Step 5: Verify**

Run: `npm run typecheck && npm run lint`
Expected: exit 0.

Run: `npx vitest run tests/i18n.test.ts tests/borrow-request-actions.test.ts`
Expected: PASS (translation parity).

- [ ] **Step 6: Commit**

```bash
git add "src/app/(app)" src/i18n/messages
git commit -m "feat: return request interface for members and staff"
```

---

### Task 9: Documentation and full verification

**Files:**
- Modify: `docs/DECISIONS.md`
- Modify: `README.md`

**Interfaces:** none.

- [ ] **Step 1: Update docs**

`docs/DECISIONS.md`: add a "Return requests" section: member request with 30-minute TTL, staff confirmation required, members cannot self-return, staff can return without a request, overdue fine at confirmation time, lost loans charge overdue plus lost-item fee.

`README.md`: add a short "Returning a book" paragraph under the borrowing workflow section.

- [ ] **Step 2: Full verification**

Run: `npm test && npm run typecheck && npm run lint && npm run build`
Expected: all 22+ test files pass, exit 0 for typecheck/lint/build.

- [ ] **Step 3: Commit**

```bash
git add docs/DECISIONS.md README.md
git commit -m "docs: return request workflow and lost fee behavior"
```
