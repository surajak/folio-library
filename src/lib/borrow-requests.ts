import "server-only";
import { and, asc, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, books, borrowRequests, copies, holds, loans, users, type BorrowRequest, type Copy } from "@/lib/db/schema";
import { activityText, stored } from "@/i18n/stored";
import { notify } from "@/lib/reminders";
import { assertBorrowEligibility, LibraryError, notifyWaitlistAvailability } from "@/lib/library";
import { getLibrarySettings } from "@/lib/settings";

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

export const REQUEST_TTL_MS = 30 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

export type RequestView = {
  id: string;
  title: string;
  barcode: string;
  memberName: string;
  requestedDays: number;
  status: BorrowRequest["status"];
  createdAt: Date;
  expiresAt: Date;
};

export async function claimableCopy(db: Executor, bookId: string): Promise<Copy | null> {
  const [copy] = await db
    .select()
    .from(copies)
    .where(
      and(
        eq(copies.bookId, bookId),
        eq(copies.status, "active"),
        sql`not exists (select 1 from loans l where l.copy_id = "copies"."id" and l.returned_at is null)`,
        sql`not exists (select 1 from borrow_requests r where r.copy_id = "copies"."id" and r.status = 'pending' and r.expires_at > now())`,
      ),
    )
    .orderBy(asc(copies.barcode))
    .limit(1);
  return copy ?? null;
}

export async function createBorrowRequest(db: DB, input: { bookId: string; userId: string }): Promise<BorrowRequest> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(sql`select id from books where id = ${input.bookId} for update`);
    const rows = (Array.isArray(locked) ? locked : (locked as { rows: unknown[] }).rows) as { id: string }[];
    if (!rows.length) throw new Error("Book not found");

    const now = new Date();
    const [existing] = await tx
      .select({ id: borrowRequests.id })
      .from(borrowRequests)
      .where(
        and(
          eq(borrowRequests.bookId, input.bookId),
          eq(borrowRequests.userId, input.userId),
          eq(borrowRequests.status, "pending"),
          sql`${borrowRequests.expiresAt} > ${now}`,
        ),
      )
      .limit(1);
    if (existing) throw new Error("Member already has a pending request for this book");

    const copy = await claimableCopy(tx, input.bookId);
    if (!copy) throw new Error("No claimable copies");

    const library = await getLibrarySettings(tx);
    if (!library) throw new Error("Library settings not found");
    const createdAt = new Date();
    const [request] = await tx
      .insert(borrowRequests)
      .values({
        bookId: input.bookId,
        copyId: copy.id,
        userId: input.userId,
        requestedDays: library.loanDays,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + REQUEST_TTL_MS),
      })
      .returning();
    return request;
  });
}

export async function checkoutBorrowRequest(db: DB, input: { requestId: string; actorId: string }) {
  return db.transaction(async (tx) => {
    const [initialRequest] = await tx
      .select({ bookId: borrowRequests.bookId })
      .from(borrowRequests)
      .where(eq(borrowRequests.id, input.requestId));
    if (!initialRequest) throw new LibraryError("errors.requestNotFound");

    const lockedBook = await tx.execute(sql`select id, title from books where id = ${initialRequest.bookId} for update`);
    const bookRows = (Array.isArray(lockedBook) ? lockedBook : (lockedBook as { rows: unknown[] }).rows) as { id: string; title: string }[];
    if (!bookRows.length) throw new LibraryError("errors.bookGone");
    const book = bookRows[0];

    const [request] = await tx.select().from(borrowRequests).where(eq(borrowRequests.id, input.requestId)).for("update");
    if (!request || request.bookId !== book.id) throw new LibraryError("errors.requestNotFound");
    if (request.status !== "pending") throw new LibraryError("errors.requestNotPending");
    const now = new Date();
    if (!isRequestLive(request, now)) throw new LibraryError("errors.requestExpired");

    const [copy] = await tx.select({ id: copies.id, barcode: copies.barcode }).from(copies).where(eq(copies.id, request.copyId));
    const freeCopies = await tx
      .select({ id: copies.id })
      .from(copies)
      .where(
        and(
          eq(copies.bookId, request.bookId),
          eq(copies.status, "active"),
          sql`not exists (select 1 from loans l where l.copy_id = "copies"."id" and l.returned_at is null)`,
        ),
      )
      .orderBy(asc(copies.barcode));
    const copyRank = freeCopies.findIndex((freeCopy) => freeCopy.id === request.copyId);
    if (!copy || copyRank < 0) {
      throw new LibraryError("errors.copyUnavailable", { barcode: copy?.barcode ?? "" });
    }

    const { member } = await assertBorrowEligibility(tx, {
      bookId: request.bookId,
      userId: request.userId,
      actorId: input.actorId,
    });
    const [loan] = await tx
      .insert(loans)
      .values({
        bookId: request.bookId,
        copyId: request.copyId,
        userId: request.userId,
        issuedById: input.actorId,
        borrowedAt: now,
        dueAt: new Date(now.getTime() + request.requestedDays * DAY),
      })
      .returning();
    const [fulfilled] = await tx
      .update(borrowRequests)
      .set({ status: "fulfilled", closedById: input.actorId, closedAt: now })
      .where(and(eq(borrowRequests.id, request.id), eq(borrowRequests.status, "pending")))
      .returning({ id: borrowRequests.id });
    if (!fulfilled) throw new LibraryError("errors.requestNotPending");

    // Borrowing leaves the waitlist; it grants no priority over the copy.
    await tx
      .update(holds)
      .set({ status: "fulfilled" })
      .where(
        and(
          eq(holds.bookId, request.bookId),
          eq(holds.userId, request.userId),
          inArray(holds.status, ["waiting", "ready"]),
        ),
      );

    await tx.insert(activity).values({
      actorId: input.actorId,
      action: "loan.request.fulfilled",
      bookId: request.bookId,
      subjectUserId: request.userId,
      ...activityText("loan.request.fulfilled", {
        member: member.name ?? member.email,
        title: book.title,
        barcode: copy.barcode,
      }),
    });
    return { loan, barcode: copy.barcode, title: book.title, memberName: member.name ?? member.email };
  });
}

export function isRequestLive(request: Pick<BorrowRequest, "expiresAt">, now: Date): boolean {
  return now.getTime() < request.expiresAt.getTime();
}

const requestView = {
  id: borrowRequests.id,
  title: books.title,
  barcode: copies.barcode,
  memberName: sql<string>`coalesce(${users.name}, ${users.email})`,
  requestedDays: borrowRequests.requestedDays,
  status: borrowRequests.status,
  createdAt: borrowRequests.createdAt,
  expiresAt: borrowRequests.expiresAt,
};

export async function listPendingRequests(db: DB): Promise<RequestView[]> {
  // A lapsed request is not actionable, so staff never see it as pending, even before a sweep.
  return db
    .select(requestView)
    .from(borrowRequests)
    .innerJoin(books, eq(books.id, borrowRequests.bookId))
    .innerJoin(copies, eq(copies.id, borrowRequests.copyId))
    .innerJoin(users, eq(users.id, borrowRequests.userId))
    .where(and(eq(borrowRequests.status, "pending"), gt(borrowRequests.expiresAt, new Date())))
    .orderBy(asc(borrowRequests.createdAt));
}

export async function listMemberRequests(db: DB, userId: string): Promise<RequestView[]> {
  const rows = await db
    .select(requestView)
    .from(borrowRequests)
    .innerJoin(books, eq(books.id, borrowRequests.bookId))
    .innerJoin(copies, eq(copies.id, borrowRequests.copyId))
    .innerJoin(users, eq(users.id, borrowRequests.userId))
    .where(eq(borrowRequests.userId, userId))
    .orderBy(desc(borrowRequests.createdAt));
  // A lapsed pending request reads as expired to the member without waiting for a sweep;
  // the stored row is only flipped by the sweep.
  const now = new Date();
  return rows.map((row) => (row.status === "pending" && !isRequestLive(row, now) ? { ...row, status: "expired" as const } : row));
}

export async function withdrawBorrowRequest(db: DB, input: { requestId: string; actorId: string; isStaff: boolean }): Promise<void> {
  await db.transaction(async (tx) => {
    const [initialRequest] = await tx.select({ bookId: borrowRequests.bookId }).from(borrowRequests).where(eq(borrowRequests.id, input.requestId));
    if (!initialRequest) throw new LibraryError("errors.requestNotFound");

    const [book] = await tx.select({ id: books.id, title: books.title }).from(books).where(eq(books.id, initialRequest.bookId)).for("update");
    if (!book) throw new LibraryError("errors.bookGone");
    const [request] = await tx.select().from(borrowRequests).where(eq(borrowRequests.id, input.requestId)).for("update");
    if (!request || request.bookId !== book.id) throw new LibraryError("errors.requestNotFound");
    if (request.status !== "pending") throw new LibraryError("errors.requestNotPending");
    if (!input.isStaff && request.userId !== input.actorId) throw new LibraryError("errors.noPermission");

    const now = new Date();
    const [member] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, request.userId));
    const memberName = member?.name ?? member?.email ?? "";
    const [withdrawn] = await tx
      .update(borrowRequests)
      .set({ status: "withdrawn", closedById: input.actorId, closedAt: now })
      .where(and(eq(borrowRequests.id, request.id), eq(borrowRequests.status, "pending")))
      .returning({ id: borrowRequests.id });
    if (!withdrawn) throw new LibraryError("errors.requestNotPending");

    await tx.insert(activity).values({
      actorId: input.actorId,
      action: "loan.request.withdrawn",
      bookId: request.bookId,
      subjectUserId: request.userId,
      ...activityText("loan.request.withdrawn", { member: memberName, title: book.title }),
    });
    await notify(tx, {
      userId: request.userId,
      kind: "request_withdrawn",
      title: stored("notify.requestWithdrawn.title", { title: book.title }),
      body: stored("notify.requestWithdrawn.body", { title: book.title }),
      href: "/loans?view=mine",
      createdAt: now,
      dedupeKey: `borrow_request:${request.id}:withdrawn`,
    });
    await notifyWaitlistAvailability(tx, { bookId: request.bookId, eventKey: `request:${request.id}:released` });
  });
}

export async function cancelOrphanedRequests(db: DB): Promise<number> {
  const pending = await db.select({ id: borrowRequests.id, bookId: borrowRequests.bookId }).from(borrowRequests).where(eq(borrowRequests.status, "pending"));
  let cancelled = 0;

  for (const candidate of pending) {
    const didCancel = await db.transaction(async (tx) => {
      const [book] = await tx.select({ id: books.id, title: books.title }).from(books).where(eq(books.id, candidate.bookId)).for("update");
      if (!book) return false;
      const [request] = await tx.select().from(borrowRequests).where(eq(borrowRequests.id, candidate.id)).for("update");
      if (!request || request.status !== "pending") return false;

      const now = new Date();
      let closeReason: "time" | "copy_unavailable" | null = null;
      if (!isRequestLive(request, now)) {
        closeReason = "time";
      } else {
        const [copy] = await tx.select({ id: copies.id }).from(copies).where(eq(copies.id, request.copyId));
        const freeCopies = await tx
          .select({ id: copies.id })
          .from(copies)
          .where(
            and(
              eq(copies.bookId, request.bookId),
              eq(copies.status, "active"),
              sql`not exists (select 1 from loans l where l.copy_id = "copies"."id" and l.returned_at is null)`,
            ),
          )
          .orderBy(asc(copies.barcode));
        const copyRank = freeCopies.findIndex((freeCopy) => freeCopy.id === request.copyId);
        if (!copy || copyRank < 0) closeReason = "copy_unavailable";
      }
      if (!closeReason) return false;

      return closeRequestAsExpired(tx, request, closeReason, now, book.title);
    });
    if (didCancel) cancelled++;
  }
  return cancelled;
}

/** Flip a pending request to expired, audit it and notify the member. Idempotent via the status guard and the dedupe key. */
async function closeRequestAsExpired(
  db: Executor,
  request: BorrowRequest,
  closeReason: "time" | "copy_unavailable",
  now: Date,
  title: string,
): Promise<boolean> {
  const [expired] = await db
    .update(borrowRequests)
    .set({ status: "expired", closeReason, closedAt: now })
    .where(and(eq(borrowRequests.id, request.id), eq(borrowRequests.status, "pending")))
    .returning({ id: borrowRequests.id });
  if (!expired) return false;

  const [member] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, request.userId));
  const memberName = member?.name ?? member?.email ?? "";
  await db.insert(activity).values({
    actorId: null,
    action: "loan.request.expired",
    bookId: request.bookId,
    subjectUserId: request.userId,
    ...activityText("loan.request.expired", { member: memberName, title }),
  });
  await notify(db, {
    userId: request.userId,
    kind: "request_expired",
    title: stored("notify.requestExpired.title", { title }),
    body: stored("notify.requestExpired.body", { title }),
    href: "/loans?view=mine",
    createdAt: now,
    dedupeKey: `borrow_request:${request.id}:expired`,
  });
  await notifyWaitlistAvailability(db, { bookId: request.bookId, eventKey: `request:${request.id}:released` });
  return true;
}

/** Flip every lapsed pending request to expired with reason `time`. Safe to run repeatedly. */
export async function expireLapsedRequests(db: DB): Promise<number> {
  const lapsed = await db
    .select({ id: borrowRequests.id })
    .from(borrowRequests)
    .where(and(eq(borrowRequests.status, "pending"), lte(borrowRequests.expiresAt, new Date())));
  let expired = 0;
  for (const candidate of lapsed) {
    const didExpire = await db.transaction(async (tx) => {
      const [request] = await tx.select().from(borrowRequests).where(eq(borrowRequests.id, candidate.id)).for("update");
      if (!request || request.status !== "pending") return false;
      const now = new Date();
      if (isRequestLive(request, now)) return false;
      const [book] = await tx.select({ title: books.title }).from(books).where(eq(books.id, request.bookId));
      return closeRequestAsExpired(tx, request, "time", now, book?.title ?? "");
    });
    if (didExpire) expired++;
  }
  return expired;
}
