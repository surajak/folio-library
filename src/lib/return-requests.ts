import "server-only";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, books, copies, loans, returnRequests, users, type ReturnRequest } from "@/lib/db/schema";
import { activityText, stored } from "@/i18n/stored";
import { notify } from "@/lib/reminders";
import { LibraryError } from "@/lib/library";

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
