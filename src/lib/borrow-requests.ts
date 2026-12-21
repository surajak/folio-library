import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { books, borrowRequests, copies, holds, users, type BorrowRequest, type Copy } from "@/lib/db/schema";
import { getLibrarySettings } from "@/lib/settings";

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

export const REQUEST_TTL_MS = 30 * 60 * 1000;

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
  const [{ count: readyHoldCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(holds)
    .where(and(eq(holds.bookId, bookId), eq(holds.status, "ready")));
  const [copy] = await db
    .select()
    .from(copies)
    .where(
      and(
        eq(copies.bookId, bookId),
        eq(copies.status, "active"),
        sql`not exists (select 1 from loans l where l.copy_id = "copies"."id" and l.returned_at is null)`,
        sql`not exists (select 1 from borrow_requests r where r.copy_id = "copies"."id" and r.status = 'pending')`,
      ),
    )
    .orderBy(asc(copies.barcode))
    .offset(readyHoldCount)
    .limit(1);
  return copy ?? null;
}

export async function createBorrowRequest(db: DB, input: { bookId: string; userId: string }): Promise<BorrowRequest> {
  return db.transaction(async (tx) => {
    const locked = await tx.execute(sql`select id from books where id = ${input.bookId} for update`);
    const rows = (Array.isArray(locked) ? locked : (locked as { rows: unknown[] }).rows) as { id: string }[];
    if (!rows.length) throw new Error("Book not found");

    const [existing] = await tx
      .select({ id: borrowRequests.id })
      .from(borrowRequests)
      .where(and(eq(borrowRequests.bookId, input.bookId), eq(borrowRequests.userId, input.userId), eq(borrowRequests.status, "pending")))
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
  return db
    .select(requestView)
    .from(borrowRequests)
    .innerJoin(books, eq(books.id, borrowRequests.bookId))
    .innerJoin(copies, eq(copies.id, borrowRequests.copyId))
    .innerJoin(users, eq(users.id, borrowRequests.userId))
    .where(eq(borrowRequests.status, "pending"))
    .orderBy(asc(borrowRequests.createdAt));
}

export async function listMemberRequests(db: DB, userId: string): Promise<RequestView[]> {
  return db
    .select(requestView)
    .from(borrowRequests)
    .innerJoin(books, eq(books.id, borrowRequests.bookId))
    .innerJoin(copies, eq(copies.id, borrowRequests.copyId))
    .innerJoin(users, eq(users.id, borrowRequests.userId))
    .where(eq(borrowRequests.userId, userId))
    .orderBy(desc(borrowRequests.createdAt));
}
