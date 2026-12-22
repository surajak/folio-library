import "server-only";
import { and, asc, desc, eq, gt, lte, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, books, copies, loans, returnRequests, users, type ReturnRequest } from "@/lib/db/schema";
import { activityText, stored } from "@/i18n/stored";
import { notify } from "@/lib/reminders";
import { LibraryError, applyReturn } from "@/lib/library";
import { getLibrarySettings } from "@/lib/settings";

type Executor = DB | Parameters<Parameters<DB["transaction"]>[0]>[0];

export const RETURN_REQUEST_TTL_MS = 30 * 60 * 1000;

export type ReturnRequestView = {
  id: string;
  loanId: string;
  title: string;
  barcode: string;
  memberName: string;
  status: ReturnRequest["status"];
  requestedAt: Date;
  expiresAt: Date;
};

function rawRows<T>(res: unknown): T[] {
  return (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as T[];
}

/** A pending return request can be acted on only before its 30-minute window lapses. */
export function isReturnRequestLive(request: Pick<ReturnRequest, "expiresAt">, now: Date): boolean {
  return now.getTime() < request.expiresAt.getTime();
}

export async function createReturnRequest(db: DB, input: { loanId: string; userId: string }): Promise<ReturnRequest> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`select b.id, b.title from books b join loans l on l.book_id = b.id where l.id = ${input.loanId} for update`,
    );
    const book = rawRows<{ id: string; title: string }>(locked)[0];
    if (!book) throw new LibraryError("errors.loanNotFound");

    const [loan] = await tx.select().from(loans).where(eq(loans.id, input.loanId)).for("update");
    if (!loan) throw new LibraryError("errors.loanNotFound");
    if (loan.returnedAt) throw new LibraryError("errors.alreadyReturned");

    const [copy] = await tx.select().from(copies).where(eq(copies.id, loan.copyId));
    if (copy?.status === "lost") throw new LibraryError("errors.loanLost");
    if (!copy) throw new LibraryError("errors.loanNotFound");
    if (loan.userId !== input.userId) throw new LibraryError("errors.returnOwn");

    const [existing] = await tx
      .select({ id: returnRequests.id })
      .from(returnRequests)
      .where(and(eq(returnRequests.loanId, loan.id), eq(returnRequests.status, "pending")))
      .limit(1);
    if (existing) throw new LibraryError("errors.returnRequestPending");

    const [member] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, input.userId));
    const memberName = member?.name ?? member?.email ?? "";
    const now = new Date();
    const [request] = await tx
      .insert(returnRequests)
      .values({
        loanId: loan.id,
        bookId: loan.bookId,
        copyId: loan.copyId,
        userId: input.userId,
        requestedAt: now,
        expiresAt: new Date(now.getTime() + RETURN_REQUEST_TTL_MS),
      })
      .returning();
    await tx.insert(activity).values({
      actorId: input.userId,
      action: "loan.return.requested",
      bookId: loan.bookId,
      subjectUserId: input.userId,
      ...activityText("loan.return.requested", { member: memberName, title: book.title, barcode: copy.barcode }),
    });
    return request;
  });
}

const requestView = {
  id: returnRequests.id,
  loanId: returnRequests.loanId,
  title: books.title,
  barcode: copies.barcode,
  memberName: sql<string>`coalesce(${users.name}, ${users.email})`,
  status: returnRequests.status,
  requestedAt: returnRequests.requestedAt,
  expiresAt: returnRequests.expiresAt,
};

export async function listPendingReturnRequests(db: DB): Promise<ReturnRequestView[]> {
  return db
    .select(requestView)
    .from(returnRequests)
    .innerJoin(books, eq(books.id, returnRequests.bookId))
    .innerJoin(copies, eq(copies.id, returnRequests.copyId))
    .innerJoin(users, eq(users.id, returnRequests.userId))
    .where(and(eq(returnRequests.status, "pending"), gt(returnRequests.expiresAt, new Date())))
    .orderBy(asc(returnRequests.requestedAt));
}

export async function listMemberReturnRequests(db: DB, userId: string): Promise<ReturnRequestView[]> {
  const rows = await db
    .select(requestView)
    .from(returnRequests)
    .innerJoin(books, eq(books.id, returnRequests.bookId))
    .innerJoin(copies, eq(copies.id, returnRequests.copyId))
    .innerJoin(users, eq(users.id, returnRequests.userId))
    .where(eq(returnRequests.userId, userId))
    .orderBy(desc(returnRequests.requestedAt));
  const now = new Date();
  return rows.map((row) =>
    row.status === "pending" && !isReturnRequestLive(row, now) ? { ...row, status: "expired" as const } : row,
  );
}

export async function withdrawReturnRequest(
  db: DB,
  input: { requestId: string; actorId: string; isStaff: boolean },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [initial] = await tx
      .select({ bookId: returnRequests.bookId })
      .from(returnRequests)
      .where(eq(returnRequests.id, input.requestId));
    if (!initial) throw new LibraryError("errors.returnRequestNotFound");

    const [book] = await tx.select({ id: books.id, title: books.title }).from(books).where(eq(books.id, initial.bookId)).for("update");
    if (!book) throw new LibraryError("errors.bookGone");
    const [request] = await tx.select().from(returnRequests).where(eq(returnRequests.id, input.requestId)).for("update");
    if (!request || request.bookId !== book.id) throw new LibraryError("errors.returnRequestNotFound");
    if (request.status !== "pending") throw new LibraryError("errors.returnRequestNotPending");
    if (!input.isStaff && request.userId !== input.actorId) throw new LibraryError("errors.noPermission");

    const [member] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, request.userId));
    const memberName = member?.name ?? member?.email ?? "";
    const now = new Date();
    const [withdrawn] = await tx
      .update(returnRequests)
      .set({ status: "withdrawn", closedById: input.actorId, closedAt: now })
      .where(and(eq(returnRequests.id, request.id), eq(returnRequests.status, "pending")))
      .returning({ id: returnRequests.id });
    if (!withdrawn) throw new LibraryError("errors.returnRequestNotPending");

    await tx.insert(activity).values({
      actorId: input.actorId,
      action: "loan.return.withdrawn",
      bookId: request.bookId,
      subjectUserId: request.userId,
      ...activityText("loan.return.withdrawn", { member: memberName, title: book.title }),
    });
    await notify(tx, {
      userId: request.userId,
      kind: "return_withdrawn",
      title: stored("notify.returnWithdrawn.title", { title: book.title }),
      body: stored("notify.returnWithdrawn.body", { title: book.title }),
      href: "/loans?view=mine",
      createdAt: now,
      dedupeKey: `return_request:${request.id}:withdrawn`,
    });
  });
}

export async function confirmReturnRequest(
  db: DB,
  input: { requestId: string; actorId: string },
): Promise<{ request: ReturnRequest; title: string; barcode: string; memberName: string }> {
  const outcome = await db.transaction(async (tx) => {
    const [initial] = await tx
      .select({ bookId: returnRequests.bookId })
      .from(returnRequests)
      .where(eq(returnRequests.id, input.requestId));
    if (!initial) return { ok: false as const, key: "errors.returnRequestNotFound" as const };

    const [book] = await tx
      .select({ id: books.id, title: books.title })
      .from(books)
      .where(eq(books.id, initial.bookId))
      .for("update");
    if (!book) return { ok: false as const, key: "errors.returnRequestNotFound" as const };
    const [request] = await tx.select().from(returnRequests).where(eq(returnRequests.id, input.requestId)).for("update");
    if (!request || request.bookId !== book.id) {
      return { ok: false as const, key: "errors.returnRequestNotFound" as const };
    }
    if (request.status !== "pending") {
      return { ok: false as const, key: "errors.returnRequestNotPending" as const };
    }
    const now = new Date();
    if (!isReturnRequestLive(request, now)) {
      return { ok: false as const, key: "errors.returnRequestExpired" as const };
    }

    const [loan] = await tx.select().from(loans).where(eq(loans.id, request.loanId)).for("update");
    const [copy] = await tx.select().from(copies).where(eq(copies.id, request.copyId));
    const [member] = await tx
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, request.userId));
    const memberName = member?.name ?? member?.email ?? "";
    if (!loan || loan.returnedAt || copy?.status === "lost") {
      await closeReturnRequestForLoan(tx, {
        loanId: request.loanId,
        status: "expired",
        actorId: input.actorId,
        reason: copy?.status === "lost" ? "lost" : "loan_closed",
      });
      return { ok: false as const, key: "errors.returnRequestExpired" as const };
    }

    const [user] = await tx.select().from(users).where(eq(users.id, loan.userId));
    if (!user || !copy) return { ok: false as const, key: "errors.loanNotFound" as const };
    const lib = await getLibrarySettings(tx);
    if (!lib) throw new LibraryError("errors.libraryNotFound");

    await applyReturn(tx, { ...loan, user, copy }, lib, { actorId: input.actorId, title: book.title });
    const closed = await closeReturnRequestForLoan(tx, {
      loanId: request.loanId,
      status: "confirmed",
      actorId: input.actorId,
      reason: null,
    });
    if (!closed) return { ok: false as const, key: "errors.returnRequestNotPending" as const };
    const [updated] = await tx.select().from(returnRequests).where(eq(returnRequests.id, request.id));
    return { ok: true as const, request: updated, title: book.title, barcode: copy.barcode, memberName };
  });
  if (!outcome.ok) throw new LibraryError(outcome.key);
  return { request: outcome.request, title: outcome.title, barcode: outcome.barcode, memberName: outcome.memberName };
}

/**
 * Close a pending return request for a loan inside the caller's transaction.
 * Used by staff returns (confirmed), lost marking and confirm races (expired).
 */
export async function closeReturnRequestForLoan(
  db: Executor,
  input: {
    loanId: string;
    status: "confirmed" | "expired";
    actorId: string | null;
    reason: "loan_closed" | "lost" | null;
  },
): Promise<boolean> {
  const [request] = await db
    .select()
    .from(returnRequests)
    .where(and(eq(returnRequests.loanId, input.loanId), eq(returnRequests.status, "pending")))
    .for("update");
  if (!request) return false;

  const [book] = await db.select({ title: books.title }).from(books).where(eq(books.id, request.bookId));
  const [copy] = await db.select({ barcode: copies.barcode }).from(copies).where(eq(copies.id, request.copyId));
  const [member] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, request.userId));
  const [actor] = input.actorId
    ? await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, input.actorId))
    : [];
  const memberName = member?.name ?? member?.email ?? "";
  const actorName = actor?.name ?? actor?.email ?? "";
  const title = book?.title ?? "";
  const now = new Date();

  const [closed] = await db
    .update(returnRequests)
    .set({
      status: input.status,
      closedById: input.actorId,
      closedAt: now,
      closeReason: input.status === "confirmed" ? null : input.reason,
    })
    .where(and(eq(returnRequests.id, request.id), eq(returnRequests.status, "pending")))
    .returning({ id: returnRequests.id });
  if (!closed) return false;

  if (input.status === "confirmed") {
    await db.insert(activity).values({
      actorId: input.actorId,
      action: "loan.return.confirmed",
      bookId: request.bookId,
      subjectUserId: request.userId,
      ...activityText("loan.return.confirmed", {
        member: actorName,
        borrower: memberName,
        title,
        barcode: copy?.barcode ?? "",
      }),
    });
    await notify(db, {
      userId: request.userId,
      kind: "return_confirmed",
      title: stored("notify.returnConfirmed.title", { title }),
      body: stored("notify.returnConfirmed.body", { title }),
      href: "/loans?view=mine",
      createdAt: now,
      dedupeKey: `return_request:${request.id}:confirmed`,
    });
  } else {
    await db.insert(activity).values({
      actorId: input.actorId,
      action: "loan.return.expired",
      bookId: request.bookId,
      subjectUserId: request.userId,
      ...activityText("loan.return.expired", { member: memberName, title }),
    });
    await notify(db, {
      userId: request.userId,
      kind: "return_expired",
      title: stored("notify.returnExpired.title", { title }),
      body: stored("notify.returnExpired.body", { title }),
      href: "/loans?view=mine",
      createdAt: now,
      dedupeKey: `return_request:${request.id}:expired`,
    });
  }
  return true;
}

async function closeExpiredReturnRequest(
  db: Executor,
  request: ReturnRequest,
  title: string,
  closeReason: "time" | "loan_closed" | "lost",
  now: Date,
): Promise<boolean> {
  const [expired] = await db
    .update(returnRequests)
    .set({ status: "expired", closeReason, closedAt: now })
    .where(and(eq(returnRequests.id, request.id), eq(returnRequests.status, "pending")))
    .returning({ id: returnRequests.id });
  if (!expired) return false;

  const [member] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, request.userId));
  const memberName = member?.name ?? member?.email ?? "";
  await db.insert(activity).values({
    actorId: null,
    action: "loan.return.expired",
    bookId: request.bookId,
    subjectUserId: request.userId,
    ...activityText("loan.return.expired", { member: memberName, title }),
  });
  await notify(db, {
    userId: request.userId,
    kind: "return_expired",
    title: stored("notify.returnExpired.title", { title }),
    body: stored("notify.returnExpired.body", { title }),
    href: "/loans?view=mine",
    createdAt: now,
    dedupeKey: `return_request:${request.id}:expired`,
  });
  return true;
}

/** Flip every lapsed pending return request to expired with reason `time`. Safe to run repeatedly. */
export async function expireLapsedReturnRequests(db: DB): Promise<number> {
  const lapsed = await db
    .select({ id: returnRequests.id })
    .from(returnRequests)
    .where(and(eq(returnRequests.status, "pending"), lte(returnRequests.expiresAt, new Date())));
  let expired = 0;
  for (const candidate of lapsed) {
    const didExpire = await db.transaction(async (tx) => {
      const [request] = await tx.select().from(returnRequests).where(eq(returnRequests.id, candidate.id)).for("update");
      if (!request || request.status !== "pending") return false;
      const now = new Date();
      if (isReturnRequestLive(request, now)) return false;
      const [book] = await tx.select({ title: books.title }).from(books).where(eq(books.id, request.bookId));
      return closeExpiredReturnRequest(tx, request, book?.title ?? "", "time", now);
    });
    if (didExpire) expired++;
  }
  return expired;
}

/** Flip pending return requests whose loan was already returned or whose copy was marked lost. */
export async function cancelClosedLoanReturnRequests(db: DB): Promise<number> {
  const pending = await db
    .select({ id: returnRequests.id })
    .from(returnRequests)
    .where(eq(returnRequests.status, "pending"));
  let cancelled = 0;
  for (const candidate of pending) {
    const didCancel = await db.transaction(async (tx) => {
      const [initial] = await tx
        .select({ bookId: returnRequests.bookId })
        .from(returnRequests)
        .where(eq(returnRequests.id, candidate.id));
      if (!initial) return false;
      const [book] = await tx.select({ id: books.id, title: books.title }).from(books).where(eq(books.id, initial.bookId)).for("update");
      if (!book) return false;
      const [request] = await tx.select().from(returnRequests).where(eq(returnRequests.id, candidate.id)).for("update");
      if (!request || request.status !== "pending") return false;

      const [loan] = await tx.select({ returnedAt: loans.returnedAt }).from(loans).where(eq(loans.id, request.loanId));
      const [copy] = await tx.select({ status: copies.status }).from(copies).where(eq(copies.id, request.copyId));
      const lost = copy?.status === "lost";
      const closedLoan = !loan || Boolean(loan.returnedAt);
      if (!lost && !closedLoan) return false;
      const reason = lost ? "lost" : "loan_closed";
      return closeExpiredReturnRequest(tx, request, book.title, reason, new Date());
    });
    if (didCancel) cancelled++;
  }
  return cancelled;
}
