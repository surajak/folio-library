import "server-only";
import { and, asc, desc, eq, gt, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb, type DB } from "@/lib/db/client";
import { activity, books, borrowRequests, copies, fines, holds, loans, reviews, users, type Copy, type CopyCondition, type Library, type Loan, type User } from "@/lib/db/schema";
import { normalizeEditionIsbn } from "@/lib/book-metadata/isbn";
import { PREFERRED_LANGUAGES, languageSpellings } from "@/lib/language-map";
import { overdueFineCents } from "@/lib/money";
import { notify } from "@/lib/reminders";
import { AppError } from "@/lib/errors";
import { activityText, keyParam, stored, type StoredText } from "@/i18n/stored";
import { getLibrarySettings } from "@/lib/settings";
import { closeReturnRequestForLoan } from "@/lib/return-requests";

const DAY = 24 * 60 * 60 * 1000;

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
type Executor = DB | Tx;

/** A rule the user broke (loan limit, overdue books, ...), with a message key for the UI. */
export class LibraryError extends AppError {}

const money = (cents: number, lib: Pick<Library, "currency">) => ({ cents, currency: lib.currency });

// ---------------------------------------------------------------------------
// Availability
// ---------------------------------------------------------------------------

// Correlated subqueries. Identifiers are written out in full on purpose: in single-table
// queries Drizzle renders columns unqualified, so `${books.id}` inside a subquery over
// another table would silently compare that table's own id column.
export const totalCopiesSql = sql<number>`(select count(*)::int from copies c where c.book_id = "books"."id" and c.status = 'active')`;
export const activeLoansSql = sql<number>`(select count(*)::int from loans l where l.book_id = "books"."id" and l.returned_at is null)`;
const readyHoldsSql = sql<number>`(select count(*)::int from holds h where h.book_id = "books"."id" and h.status = 'ready')`;
const pendingClaimsSql = sql<number>`(select count(*)::int from borrow_requests br where br.book_id = "books"."id" and br.status = 'pending' and br.expires_at > now())`;
const waitingHoldsSql = sql<number>`(select count(*)::int from holds h where h.book_id = "books"."id" and h.status = 'waiting')`;
const avgRatingSql = sql<number | null>`(select round(avg(r.rating)::numeric, 1)::float from reviews r where r.book_id = "books"."id")`;
const reviewCountSql = sql<number>`(select count(*)::int from reviews r where r.book_id = "books"."id")`;
export const loanCountSql = sql<number>`(select count(*)::int from loans l where l.book_id = "books"."id")`;

export const bookListColumns = {
  id: books.id,
  title: books.title,
  author: books.author,
  isbn: books.isbn,
  genre: books.genre,
  tags: books.tags,
  publishedYear: books.publishedYear,
  publisher: books.publisher,
  pages: books.pages,
  language: books.language,
  coverUrl: books.coverUrl,
  location: books.location,
  createdAt: books.createdAt,
  totalCopies: totalCopiesSql,
  activeLoans: activeLoansSql,
  readyHolds: readyHoldsSql,
  pendingClaims: pendingClaimsSql,
  waitingHolds: waitingHoldsSql,
  avgRating: avgRatingSql,
  reviewCount: reviewCountSql,
  loanCount: loanCountSql,
};

export type BookListItem = {
  id: string;
  title: string;
  author: string;
  isbn: string | null;
  genre: string | null;
  tags: string[];
  publishedYear: number | null;
  publisher: string | null;
  pages: number | null;
  language: string;
  coverUrl: string | null;
  location: string | null;
  createdAt: Date;
  totalCopies: number;
  activeLoans: number;
  readyHolds: number;
  waitingHolds: number;
  avgRating: number | null;
  reviewCount: number;
  loanCount: number;
  available: number;
};

export function withAvailability<T extends { totalCopies: number; activeLoans: number; pendingClaims: number }>(b: T) {
  const { pendingClaims, ...book } = b;
  return { ...book, available: Math.max(0, b.totalCopies - b.activeLoans - pendingClaims) };
}

async function requireLibrarySettings(db: Executor): Promise<Library> {
  const lib = await getLibrarySettings(db);
  if (!lib) throw new LibraryError("errors.libraryNotFound");
  return lib;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export const SEARCH_FIELDS = ["all", "title", "author", "isbn", "genre", "tags", "publisher"] as const;
export type SearchField = (typeof SEARCH_FIELDS)[number];
export const SEARCH_LANGUAGES = ["en", "mr", "hi", "other"] as const;
export type SearchLanguage = (typeof SEARCH_LANGUAGES)[number];
export const SORTS = ["relevance", "title", "author", "newest", "year", "popular", "rating"] as const;
export type Sort = (typeof SORTS)[number];

export type BookSearch = {
  q?: string;
  field?: SearchField;
  genre?: string;
  language?: SearchLanguage;
  availableOnly?: boolean;
  yearFrom?: number;
  yearTo?: number;
  sort?: Sort;
  limit?: number;
};

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => "\\" + m);

const ISBN_LIKE = /^(?:97[89]\d{10}|\d{9}[\dXx])$/;

/** Every valid stored form of a typed or scanned ISBN (ISBN-10 and ISBN-13). */
function isbnForms(raw: string): string[] {
  const { isbn10, isbn13 } = normalizeEditionIsbn(raw);
  return [isbn13, isbn10].filter((v): v is string => Boolean(v));
}

const PREFERRED_LANGUAGE_SPELLINGS = PREFERRED_LANGUAGES.flatMap((code) => languageSpellings(code));

/** Stored book languages are free text ("English", "en", "eng"), so match every spelling. */
function languageInSql(spellings: string[]): SQL {
  return sql`lower(trim(${books.language})) in (${sql.join(spellings.map((s) => sql`${s}`), sql`, `)})`;
}

export async function searchBooks(params: BookSearch): Promise<BookListItem[]> {
  const db = await getDb();
  const where: SQL[] = [];
  const rawQuery = params.q?.trim();
  const q = rawQuery ? rawQuery.replace(/^isbn(?:-?1[03])?\s*[:#-]?\s*/i, "").trim() || rawQuery : undefined;
  const field = params.field ?? "all";

  if (q) {
    // Every word must match somewhere, so "le guin earthsea" finds the right book.
    const terms = field === "isbn" ? [q] : q.split(/\s+/).filter(Boolean).slice(0, 8);
    for (const term of terms) {
      const compact = term.replace(/[-\s]/g, "");
      const forms = isbnForms(compact);
      if (field === "isbn" || (field === "all" && forms.length > 0 && ISBN_LIKE.test(compact))) {
        // A full ISBN finds its book in either ISBN-10 or ISBN-13 form, hyphenated or not.
        const p = `%${escapeLike(compact)}%`;
        const isbnMatch = or(
          ilike(books.isbn, p),
          ...forms.map((f) => sql`lower(${books.isbn}) = ${f.toLowerCase()}`),
        );
        where.push(
          field === "all"
            ? or(isbnMatch, sql`exists (select 1 from copies c where c.book_id = "books"."id" and c.barcode ilike ${p})`)!
            : isbnMatch!,
        );
        continue;
      }
      const p = `%${escapeLike(term)}%`;
      const tagMatch = sql`array_to_string(${books.tags}, ' ') ilike ${p}`;
      const byField: Record<SearchField, SQL | undefined> = {
        title: ilike(books.title, p),
        author: ilike(books.author, p),
        isbn: ilike(books.isbn, p),
        genre: ilike(books.genre, p),
        tags: tagMatch,
        publisher: ilike(books.publisher, p),
        all: or(
          ilike(books.title, p),
          ilike(books.author, p),
          ilike(books.isbn, p),
          ilike(books.genre, p),
          ilike(books.publisher, p),
          ilike(books.language, p),
          ilike(books.description, p),
          tagMatch,
          // A copy's barcode finds its book too.
          sql`exists (select 1 from copies c where c.book_id = "books"."id" and c.barcode ilike ${p})`,
        ),
      };
      where.push(byField[field]!);
    }
  }
  if (params.genre) where.push(eq(books.genre, params.genre));
  if (params.language) {
    where.push(
      params.language === "other"
        ? sql`not (${languageInSql(PREFERRED_LANGUAGE_SPELLINGS)})`
        : languageInSql(languageSpellings(params.language)),
    );
  }
  if (params.yearFrom) where.push(sql`${books.publishedYear} >= ${params.yearFrom}`);
  if (params.yearTo) where.push(sql`${books.publishedYear} <= ${params.yearTo}`);
  if (params.availableOnly) where.push(sql`${totalCopiesSql} - ${activeLoansSql} - ${pendingClaimsSql} > 0`);

  const sort = params.sort ?? (q ? "relevance" : "title");
  const orderBy: SQL[] = [];
  switch (sort) {
    case "relevance":
      if (q) {
        const starts = `${escapeLike(q)}%`;
        const contains = `%${escapeLike(q)}%`;
        const exact = [
          sql`lower(${books.title}) = lower(${q})`,
          ...isbnForms(q.replace(/[-\s]/g, "")).map((f) => sql`lower(${books.isbn}) = ${f.toLowerCase()}`),
        ];
        // Exact title or ISBN beats prefix, then contains, then author matches.
        const ranks: SQL[] = [
          sql`(${sql.join(exact, sql` or `)})`,
          sql`${books.title} ilike ${starts}`,
          sql`${books.title} ilike ${contains}`,
          sql`${books.author} ilike ${starts}`,
          sql`${books.author} ilike ${contains}`,
        ];
        orderBy.push(
          sql`case ${sql.join(ranks.map((cond, i) => sql`when ${cond} then ${sql.raw(String(i))}`), sql` `)} else ${sql.raw(String(ranks.length))} end`,
        );
      }
      // Within the same match bucket, English/Marathi/Hindi editions come first.
      orderBy.push(sql`case when ${languageInSql(PREFERRED_LANGUAGE_SPELLINGS)} then 0 else 1 end`);
      orderBy.push(asc(books.title));
      break;
    case "author":
      orderBy.push(asc(books.author), asc(books.title));
      break;
    case "newest":
      orderBy.push(desc(books.createdAt));
      break;
    case "year":
      orderBy.push(sql`${books.publishedYear} desc nulls last`);
      break;
    case "popular":
      orderBy.push(desc(loanCountSql), asc(books.title));
      break;
    case "rating":
      orderBy.push(sql`${avgRatingSql} desc nulls last`, asc(books.title));
      break;
    default:
      orderBy.push(asc(books.title));
  }

  const rows = await db
    .select(bookListColumns)
    .from(books)
    .where(and(...where))
    .orderBy(...orderBy)
    .limit(params.limit ?? 200);
  return rows.map(withAvailability);
}

export async function getGenres(): Promise<string[]> {
  const db = await getDb();
  const rows = await db
    .selectDistinct({ genre: books.genre })
    .from(books)
    .where(sql`${books.genre} is not null`)
    .orderBy(asc(books.genre));
  return rows.map((r) => r.genre!).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Book detail
// ---------------------------------------------------------------------------

export async function getBook(id: string) {
  const db = await getDb();
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [owner] = await db.select({ id: books.id }).from(books).where(eq(books.id, id));
  if (!owner) return null;
  const [row] = await db
    .select({ ...bookListColumns, description: books.description, updatedAt: books.updatedAt })
    .from(books)
    .where(eq(books.id, id));

  const [activeLoans, queue, bookReviews, history, bookCopies] = await Promise.all([
    db.query.loans.findMany({
      where: and(eq(loans.bookId, id), isNull(loans.returnedAt)),
      with: { user: { columns: { id: true, name: true, email: true } }, copy: { columns: { barcode: true } } },
      orderBy: asc(loans.dueAt),
    }),
    db.query.holds.findMany({
      where: and(eq(holds.bookId, id), inArray(holds.status, ["waiting", "ready"])),
      with: { user: { columns: { id: true, name: true, email: true } } },
      orderBy: asc(holds.createdAt),
    }),
    db.query.reviews.findMany({
      where: eq(reviews.bookId, id),
      with: { user: { columns: { id: true, name: true } } },
      orderBy: desc(reviews.createdAt),
    }),
    db.query.loans.findMany({
      where: eq(loans.bookId, id),
      with: { user: { columns: { id: true, name: true } }, copy: { columns: { barcode: true } } },
      orderBy: desc(loans.borrowedAt),
      limit: 15,
    }),
    db.query.copies.findMany({ where: eq(copies.bookId, id), orderBy: asc(copies.barcode) }),
  ]);

  const loanByCopy = new Map(activeLoans.map((l) => [l.copyId, l]));
  const copyList = bookCopies.map((c) => ({ ...c, loan: loanByCopy.get(c.id) ?? null }));
  return { book: withAvailability(row), activeLoans, queue, reviews: bookReviews, history, copies: copyList };
}

export async function getSimilarBooks(book: { id: string; genre: string | null; author: string; tags: string[] }) {
  const db = await getDb();
  const tagOverlap = book.tags.length
    ? sql`cardinality(array(select unnest(${books.tags}) intersect select unnest(ARRAY[${sql.join(
        book.tags.map((t) => sql`${t}`),
        sql`, `,
      )}]::text[])))`
    : sql`0`;
  const score = sql<number>`(case when ${books.author} = ${book.author} then 3 else 0 end) + (case when ${books.genre} = ${book.genre} then 2 else 0 end) + ${tagOverlap}`;
  const rows = await db
    .select({ ...bookListColumns, score })
    .from(books)
    .where(and(sql`${books.id} <> ${book.id}`, sql`${score} > 0`))
    .orderBy(desc(score), desc(loanCountSql))
    .limit(6);
  return rows.map(withAvailability);
}

// ---------------------------------------------------------------------------
// Holds queue
// ---------------------------------------------------------------------------

/**
 * A hold is an availability notice, not a reservation: when a copy becomes free, tell every
 * eligible member on the waitlist and leave the copy for whoever borrows it first.
 * `eventKey` identifies what freed the copy, so one event notifies each member once.
 */
export async function notifyWaitlistAvailability(
  db: Executor,
  { bookId, eventKey }: { bookId: string; eventKey: string },
): Promise<number> {
  const [book] = await db
    .select({ totalCopies: totalCopiesSql, activeLoans: activeLoansSql, pendingClaims: pendingClaimsSql, title: books.title })
    .from(books)
    .where(eq(books.id, bookId));
  if (!book) return 0;
  if (book.totalCopies - book.activeLoans - book.pendingClaims <= 0) return 0;

  const lib = await requireLibrarySettings(db);
  const waiting = await db.query.holds.findMany({
    where: and(
      eq(holds.bookId, bookId),
      eq(holds.status, "waiting"),
      // Members who already have the book or are already in the borrowing flow get nothing new.
      sql`not exists (select 1 from loans l where l.book_id = "holds"."book_id" and l.user_id = "holds"."user_id" and l.returned_at is null)`,
      sql`not exists (select 1 from borrow_requests br where br.book_id = "holds"."book_id" and br.user_id = "holds"."user_id" and br.status = 'pending' and br.expires_at > now())`,
      // Accounts without library access are not eligible for availability notifications.
      sql`not exists (select 1 from users u where u.id = "holds"."user_id" and u.role is null)`,
    ),
  });
  for (const hold of waiting) {
    await notify(db, {
      userId: hold.userId,
      kind: "hold_ready",
      title: stored("notify.holdAvailable.title", { title: book.title }),
      body: stored("notify.holdAvailable.body", { title: book.title, library: lib.name }),
      href: `/books/${bookId}`,
      dedupeKey: `hold_available:${hold.id}:${eventKey}`,
    });
  }
  return waiting.length;
}

// ---------------------------------------------------------------------------
// Members, fines
// ---------------------------------------------------------------------------

async function memberUser(db: Executor, userId: string) {
  const [user] = await db
    .select({ role: users.role, name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.id, userId), sql`${users.role} is not null`));
  return user ?? null;
}

/** Sum of a member's unpaid fines, in cents. */
export async function getBalance(db: Executor, userId: string) {
  const [{ total }] = await db
    .select({ total: sql<number>`coalesce(sum(${fines.amountCents}), 0)::int` })
    .from(fines)
    .where(and(eq(fines.userId, userId), eq(fines.status, "open")));
  return total;
}

export async function assertBorrowEligibility(db: Executor, { bookId, userId, actorId }: { bookId: string; userId: string; actorId: string }) {
  const lib = await requireLibrarySettings(db);
  const member = await memberUser(db, userId);
  if (!member) throw new LibraryError("errors.notMember");

  const active = await db.query.loans.findMany({ where: and(eq(loans.userId, userId), isNull(loans.returnedAt)) });
  if (active.some((loan) => loan.bookId === bookId)) {
    throw new LibraryError(actorId === userId ? "errors.alreadyHaveIt" : "errors.memberHasIt", { member: member.name ?? member.email });
  }
  if (active.length >= lib.maxLoans) throw new LibraryError("errors.loanLimit", { count: lib.maxLoans });
  if (active.some((loan) => loan.dueAt < new Date())) throw new LibraryError("errors.overdueFirst");
  const owed = await getBalance(db, userId);
  if (lib.blockAtCents > 0 && owed >= lib.blockAtCents) {
    throw new LibraryError("errors.finesBlock", { amount: money(owed, lib) });
  }

  return { lib, member };
}

async function chargeFine(
  db: Executor,
  lib: Library,
  f: { userId: string; loanId?: string | null; amountCents: number; reason: "overdue" | "lost" | "damaged"; note?: string | null; about: StoredText },
) {
  if (f.amountCents <= 0) return null;
  const [fine] = await db
    .insert(fines)
    .values({ userId: f.userId, loanId: f.loanId ?? null, amountCents: f.amountCents, reason: f.reason, note: f.note ?? null })
    .returning();
  await notify(db, {
    userId: f.userId,
    kind: "fine",
    title: stored(`notify.fine.${f.reason}`, { amount: money(f.amountCents, lib) }),
    body: f.about,
    href: "/loans?view=mine",
    dedupeKey: `fine:${fine.id}`,
  });
  return fine;
}

// ---------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------

async function lockBook(tx: Executor, bookId: string) {
  const res = await tx.execute(sql`select id, title from books where id = ${bookId} for update`);
  const rows = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as { id: string; title: string }[];
  if (!rows.length) throw new LibraryError("errors.bookGone");
  return rows[0];
}

/**
 * Lends a copy. Pass `barcode` to lend a specific copy (scanned at the desk); otherwise the
 * first free copy is used. All the library's rules are checked inside one transaction that
 * locks the book row, so two people can never get the last copy.
 */
export async function borrowBook({
  bookId,
  userId,
  actorId,
  barcode,
}: {
  bookId: string;
  userId: string;
  actorId: string;
  barcode?: string;
}) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const book = await lockBook(tx, bookId);
    const { lib, member } = await assertBorrowEligibility(tx, { bookId, userId, actorId });

    // Free copies: active and not currently on loan.
    const free = await tx
      .select({ id: copies.id, barcode: copies.barcode })
      .from(copies)
      .where(
        and(
          eq(copies.bookId, bookId),
          eq(copies.status, "active"),
          sql`not exists (select 1 from loans l where l.copy_id = "copies"."id" and l.returned_at is null)`,
        ),
      )
      .orderBy(asc(copies.barcode));
    // Live pending borrowing requests claim a specific copy. Keep other members' claims out of
    // the choices so a staff issue cannot take a copy another member is waiting for, while
    // honouring the target member's own claim first.
    const now = new Date();
    const pending = await tx
      .select({ id: borrowRequests.id, userId: borrowRequests.userId, copyId: borrowRequests.copyId })
      .from(borrowRequests)
      .where(
        and(
          eq(borrowRequests.bookId, bookId),
          eq(borrowRequests.status, "pending"),
          gt(borrowRequests.expiresAt, now),
        ),
      );
    const pendingRequest = pending.find((r) => r.userId === userId);
    const claimedByOthers = new Set(pending.filter((r) => r.userId !== userId).map((r) => r.copyId));
    const selectable = free.filter((c) => !claimedByOthers.has(c.id));
    if (selectable.length <= 0) {
      throw new LibraryError(claimedByOthers.size > 0 && free.length > 0 ? "errors.reservedForOthers" : "errors.noCopies");
    }
    let copy = selectable[0];
    if (pendingRequest) {
      const claimed = selectable.find((c) => c.id === pendingRequest.copyId);
      if (claimed) copy = claimed;
    }
    if (barcode) {
      const wanted = barcode.trim().toUpperCase();
      const match = selectable.find((c) => c.barcode.toUpperCase() === wanted);
      if (!match) throw new LibraryError("errors.copyUnavailable", { barcode: wanted });
      copy = match;
    }

    // Borrowing leaves the waitlist; it grants no priority over the copy.
    await tx
      .update(holds)
      .set({ status: "fulfilled" })
      .where(and(eq(holds.bookId, bookId), eq(holds.userId, userId), inArray(holds.status, ["waiting", "ready"])));

    const [loan] = await tx
      .insert(loans)
      .values({
        bookId,
        copyId: copy.id,
        userId,
        issuedById: actorId !== userId ? actorId : null,
        borrowedAt: now,
        dueAt: new Date(now.getTime() + lib.loanDays * DAY),
      })
      .returning();
    await tx.insert(activity).values({
      actorId,
      action: "loan.borrow",
      bookId,
      subjectUserId: userId,
      ...activityText(actorId === userId ? "activity.borrow" : "activity.checkOut", {
        member: member.name ?? member.email,
        title: book.title,
        barcode: copy.barcode,
      }),
    });
    // A direct borrow or staff issue satisfies a live request on the same book.
    if (pendingRequest) {
      const [closed] = await tx
        .update(borrowRequests)
        .set({ status: "fulfilled", closedById: actorId, closedAt: now })
        .where(and(eq(borrowRequests.id, pendingRequest.id), eq(borrowRequests.status, "pending")))
        .returning({ id: borrowRequests.id });
      if (closed) {
        await tx.insert(activity).values({
          actorId,
          action: "loan.request.fulfilled",
          bookId,
          subjectUserId: userId,
          ...activityText("loan.request.fulfilled", {
            member: member.name ?? member.email,
            title: book.title,
            barcode: copy.barcode,
          }),
        });
      }
    }
    return { loan, barcode: copy.barcode, title: book.title, memberName: member.name ?? member.email };
  });
}

export type ReturnResult = {
  title: string;
  late: boolean;
  fineCents: number;
  currency: string;
  memberName: string;
};

/** Shared return effects: close the loan, record condition, charge overdue fee, log and release holds. */
export async function applyReturn(
  tx: Executor,
  loan: Loan & { user: User; copy: Copy },
  lib: Library,
  options: { actorId: string; title: string; condition?: CopyCondition },
): Promise<ReturnResult> {
  const now = new Date();
  await tx.update(loans).set({ returnedAt: now }).where(eq(loans.id, loan.id));
  if (options.condition && options.condition !== loan.copy.condition) {
    await tx.update(copies).set({ condition: options.condition }).where(eq(copies.id, loan.copyId));
  }
  const late = loan.dueAt < now;
  const fine = await chargeFine(tx, lib, {
    userId: loan.userId,
    loanId: loan.id,
    amountCents: overdueFineCents(lib, loan.dueAt, now),
    reason: "overdue",
    about: stored("notify.fine.aboutLate", { title: options.title }),
  });
  await tx.insert(activity).values({
    actorId: options.actorId,
    action: "loan.return",
    bookId: loan.bookId,
    subjectUserId: loan.userId,
    ...activityText(fine ? "activity.returnFine" : late ? "activity.returnLate" : "activity.return", {
      member: loan.user.name ?? loan.user.email,
      title: options.title,
      barcode: loan.copy.barcode,
      amount: fine ? money(fine.amountCents, lib) : null,
    }),
  });
  await notifyWaitlistAvailability(tx, { bookId: loan.bookId, eventKey: `return:${loan.id}` });
  return {
    title: options.title,
    late,
    fineCents: fine?.amountCents ?? 0,
    currency: lib.currency,
    memberName: loan.user.name ?? loan.user.email,
  };
}

/**
 * Closes a loan. Late returns are charged by the library's fine rules; staff can record the
 * copy's condition at check-in.
 */
export async function returnLoan({
  loanId,
  actorId,
  isStaff,
  condition,
}: {
  loanId: string;
  actorId: string;
  isStaff: boolean;
  condition?: CopyCondition;
}) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const initial = await tx.query.loans.findFirst({ where: eq(loans.id, loanId), with: { user: true, copy: true } });
    if (!initial) throw new LibraryError("errors.loanNotFound");
    const book = await lockBook(tx, initial.bookId);
    const [loan] = await tx.select().from(loans).where(eq(loans.id, loanId)).for("update");
    if (!loan) throw new LibraryError("errors.loanNotFound");
    if (loan.returnedAt) throw new LibraryError("errors.alreadyReturned");
    if (!isStaff && loan.userId !== actorId) throw new LibraryError("errors.returnOwn");
    const lib = await requireLibrarySettings(tx);

    const result = await applyReturn(tx, { ...loan, user: initial.user, copy: initial.copy }, lib, {
      actorId,
      title: book.title,
      condition: isStaff ? condition : undefined,
    });
    await closeReturnRequestForLoan(tx, { loanId, status: "confirmed", actorId, reason: null });
    return result;
  });
}

/** Desk check-in: scan a copy's barcode instead of finding the loan. */
export async function checkInByBarcode({ barcode, actorId, condition }: { barcode: string; actorId: string; condition?: CopyCondition }) {
  const db = await getDb();
  const code = barcode.trim().toUpperCase();
  if (!code) throw new LibraryError("errors.barcodeRequired");
  const [row] = await db
    .select({ loanId: loans.id })
    .from(loans)
    .innerJoin(copies, eq(copies.id, loans.copyId))
    .where(and(sql`upper(${copies.barcode}) = ${code}`, isNull(loans.returnedAt)));
  if (!row) {
    const [exists] = await db
      .select({ id: copies.id })
      .from(copies)
      .innerJoin(books, eq(books.id, copies.bookId))
      .where(sql`upper(${copies.barcode}) = ${code}`);
    throw new LibraryError(exists ? "errors.copyNotOnLoan" : "errors.noSuchBarcode", { barcode: code });
  }
  return returnLoan({ loanId: row.loanId, actorId, isStaff: true, condition });
}

export async function renewLoan({ loanId, actorId, isStaff }: { loanId: string; actorId: string; isStaff: boolean }) {
  const db = await getDb();
  const loan = await db.query.loans.findFirst({ where: eq(loans.id, loanId), with: { book: true } });
  if (!loan || loan.returnedAt) throw new LibraryError("errors.loanNotFound");
  if (!isStaff && loan.userId !== actorId) throw new LibraryError("errors.renewOwn");
  const lib = await requireLibrarySettings(db);
  if (loan.renewals >= lib.maxRenewals) throw new LibraryError("errors.renewLimit", { count: lib.maxRenewals });
  const waiting = await db.query.holds.findFirst({
    where: and(eq(holds.bookId, loan.bookId), eq(holds.status, "waiting")),
  });
  if (waiting) throw new LibraryError("errors.renewWaiting");

  const base = Math.max(loan.dueAt.getTime(), Date.now());
  const dueAt = new Date(base + lib.loanDays * DAY);
  await db.update(loans).set({ dueAt, renewals: loan.renewals + 1 }).where(eq(loans.id, loanId));
  await db.insert(activity).values({
    actorId,
    action: "loan.renew",
    bookId: loan.bookId,
    subjectUserId: loan.userId,
    ...activityText("activity.renew", { title: loan.book.title, date: dueAt }),
  });
  return { dueAt, title: loan.book.title };
}

/** Closes a loan whose copy never came back: the copy is marked lost and overdue plus lost fees are charged. */
export async function markLoanLost({ loanId, actorId }: { loanId: string; actorId: string }) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const initial = await tx.query.loans.findFirst({ where: eq(loans.id, loanId), with: { user: true, copy: true } });
    if (!initial) throw new LibraryError("errors.loanNotFound");
    const book = await lockBook(tx, initial.bookId);
    const [loan] = await tx.select().from(loans).where(eq(loans.id, loanId)).for("update");
    if (!loan || loan.returnedAt) throw new LibraryError("errors.loanNotFound");
    const lib = await requireLibrarySettings(tx);

    const now = new Date();
    await tx.update(loans).set({ returnedAt: now }).where(eq(loans.id, loanId));
    await tx.update(copies).set({ status: "lost" }).where(eq(copies.id, loan.copyId));

    const overdueCents = overdueFineCents(lib, loan.dueAt, now);
    const overdueFine = await chargeFine(tx, lib, {
      userId: loan.userId,
      loanId,
      amountCents: overdueCents,
      reason: "overdue",
      about: stored("notify.fine.aboutLate", { title: book.title }),
    });
    const lostFine = await chargeFine(tx, lib, {
      userId: loan.userId,
      loanId,
      amountCents: lib.lostItemFeeCents,
      reason: "lost",
      note: initial.copy.barcode,
      about: stored("notify.fine.aboutLost", { title: book.title, barcode: initial.copy.barcode }),
    });
    const feeCents = (overdueFine?.amountCents ?? 0) + (lostFine?.amountCents ?? 0);

    await tx.insert(activity).values({
      actorId,
      action: "copy.lost",
      bookId: loan.bookId,
      subjectUserId: loan.userId,
      ...activityText(feeCents > 0 ? "activity.lostFee" : "activity.lost", {
        member: initial.user.name ?? initial.user.email,
        title: book.title,
        barcode: initial.copy.barcode,
        amount: feeCents > 0 ? money(feeCents, lib) : null,
      }),
    });
    await closeReturnRequestForLoan(tx, { loanId, status: "expired", actorId, reason: "lost" });
    return {
      title: book.title,
      barcode: initial.copy.barcode,
      feeCents,
      overdueCents,
      currency: lib.currency,
    };
  });
}

// ---------------------------------------------------------------------------
// Holds
// ---------------------------------------------------------------------------

export async function placeHold({ bookId, userId }: { bookId: string; userId: string }) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const book = await lockBook(tx, bookId);
    if (!(await memberUser(tx, userId))) throw new LibraryError("errors.youNotMember");
    const existing = await tx.query.holds.findFirst({
      where: and(eq(holds.bookId, bookId), eq(holds.userId, userId), inArray(holds.status, ["waiting", "ready"])),
    });
    if (existing) throw new LibraryError("errors.alreadyWaiting");
    const hasIt = await tx.query.loans.findFirst({
      where: and(eq(loans.bookId, bookId), eq(loans.userId, userId), isNull(loans.returnedAt)),
    });
    if (hasIt) throw new LibraryError("errors.alreadyHaveIt");

    const [hold] = await tx.insert(holds).values({ bookId, userId }).returning();
    const member = await tx.query.users.findFirst({ where: eq(users.id, userId) });
    await tx.insert(activity).values({
      actorId: userId,
      action: "hold.place",
      bookId,
      subjectUserId: userId,
      ...activityText("activity.holdPlace", { member: member?.name ?? member?.email ?? "?", title: book.title }),
    });
    // Compare inside SQL: Postgres keeps microseconds, a JavaScript Date only milliseconds.
    const position = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(holds)
      .where(
        and(
          eq(holds.bookId, bookId),
          eq(holds.status, "waiting"),
          sql`${holds.createdAt} <= (select h2.created_at from holds h2 where h2.id = ${hold.id})`,
        ),
      );
    return { title: book.title, position: position[0].n };
  });
}

export async function cancelHold({ holdId, actorId, isStaff }: { holdId: string; actorId: string; isStaff: boolean }) {
  const db = await getDb();
  const hold = await db.query.holds.findFirst({ where: eq(holds.id, holdId), with: { book: true } });
  if (!hold || !["waiting", "ready"].includes(hold.status)) throw new LibraryError("errors.holdNotFound");
  if (!isStaff && hold.userId !== actorId) throw new LibraryError("errors.cancelOwn");
  await db.update(holds).set({ status: "cancelled" }).where(eq(holds.id, holdId));
  return { title: hold.book.title };
}

// ---------------------------------------------------------------------------
// Copies
// ---------------------------------------------------------------------------

/** Next free barcodes, e.g. CEN-00071. Call inside a transaction that locks the settings row. */
async function nextBarcodes(tx: Executor, lib: Library, count: number) {
  const prefix = `${lib.code}-`;
  const [{ max }] = await tx
    .select({ max: sql<number>`coalesce(max(substring(${copies.barcode} from ${prefix.length + 1}::int)::int), 0)::int` })
    .from(copies)
    .where(sql`${copies.barcode} like ${prefix + "%"} and substring(${copies.barcode} from ${prefix.length + 1}::int) ~ '^[0-9]+$'`);
  return Array.from({ length: count }, (_, i) => `${prefix}${String(max + i + 1).padStart(5, "0")}`);
}

/** Adds copies with fresh barcodes. Pass `tx` to run inside an existing transaction (e.g. when creating a book). */
export async function addCopies(
  {
    bookId,
    count,
    condition = "new",
    actorId,
  }: {
    bookId: string;
    count: number;
    condition?: CopyCondition;
    actorId: string | null;
  },
  tx?: Executor,
) {
  if (!Number.isInteger(count) || count < 1 || count > 50) throw new LibraryError("errors.copyCount");
  const work = async (t: Executor) => {
    const lib = await requireLibrarySettings(t);
    await t.execute(sql`select id from libraries where id = ${lib.id} for update`);
    const book = await lockBook(t, bookId);
    const barcodes = await nextBarcodes(t, lib, count);
    const created = await t
      .insert(copies)
      .values(barcodes.map((barcode) => ({ bookId, barcode, condition })))
      .returning();
    if (actorId) {
      await t.insert(activity).values({
        actorId,
        action: "copy.add",
        bookId,
        ...activityText(count === 1 ? "activity.copyAddOne" : "activity.copyAdd", {
          count,
          title: book.title,
          first: barcodes[0],
          last: barcodes.at(-1),
        }),
      });
    }
    await notifyWaitlistAvailability(t, { bookId, eventKey: `copies:${created[0].id}` });
    return { title: book.title, barcodes: created.map((c) => c.barcode) };
  };
  if (tx) return work(tx);
  const db = await getDb();
  return db.transaction(work);
}

/** Change a copy's condition or status. Copies on loan can't be withdrawn (use "mark lost"). */
export async function updateCopy({
  copyId,
  condition,
  status,
  note,
  actorId,
}: {
  copyId: string;
  condition?: CopyCondition;
  status?: "active" | "lost" | "withdrawn";
  note?: string | null;
  actorId: string;
}) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const copy = await tx.query.copies.findFirst({ where: eq(copies.id, copyId), with: { book: true } });
    if (!copy) throw new LibraryError("errors.copyNotFound");
    await lockBook(tx, copy.bookId);
    if (status && status !== "active" && status !== copy.status) {
      const onLoan = await tx.query.loans.findFirst({ where: and(eq(loans.copyId, copyId), isNull(loans.returnedAt)) });
      if (onLoan) throw new LibraryError("errors.copyOnLoan", { barcode: copy.barcode });
    }
    const patch: Partial<typeof copies.$inferInsert> = {};
    if (condition && condition !== copy.condition) patch.condition = condition;
    if (status && status !== copy.status) patch.status = status;
    if (note !== undefined && (note || null) !== copy.note) patch.note = note || null;
    if (!Object.keys(patch).length) return { barcode: copy.barcode, title: copy.book.title, what: "unchanged" as const };
    await tx.update(copies).set(patch).where(eq(copies.id, copyId));
    const what = patch.status ?? (patch.condition ? ("condition" as const) : ("note" as const));
    await tx.insert(activity).values({
      actorId,
      action: "copy.update",
      bookId: copy.bookId,
      ...activityText(`activity.copyUpdate.${what}`, {
        barcode: copy.barcode,
        title: copy.book.title,
        condition: keyParam(`conditions.${patch.condition ?? copy.condition}`),
      }),
    });
    if (patch.status === "active" && copy.status !== "active") {
      await notifyWaitlistAvailability(tx, { bookId: copy.bookId, eventKey: `copy:${copyId}:restored` });
    }
    return { barcode: copy.barcode, title: copy.book.title, what };
  });
}

// ---------------------------------------------------------------------------
// Fines
// ---------------------------------------------------------------------------

export async function resolveFine({
  fineId,
  outcome,
  actorId,
  note,
}: {
  fineId: string;
  outcome: "paid" | "waived";
  actorId: string;
  note?: string;
}) {
  const db = await getDb();
  const fine = await db.query.fines.findFirst({ where: eq(fines.id, fineId), with: { user: true } });
  if (!fine) throw new LibraryError("errors.fineNotFound");
  if (fine.status !== "open") throw new LibraryError("errors.fineSettled");
  const lib = await requireLibrarySettings(db);
  await db
    .update(fines)
    .set({ status: outcome, resolvedAt: new Date(), resolvedById: actorId, note: note?.trim() || fine.note })
    .where(and(eq(fines.id, fineId), eq(fines.status, "open")));
  const amount = money(fine.amountCents, lib);
  await db.insert(activity).values({
    actorId,
    action: outcome === "paid" ? "fine.paid" : "fine.waived",
    subjectUserId: fine.userId,
    ...activityText(outcome === "paid" ? "activity.finePaid" : "activity.fineWaived", {
      amount,
      reason: keyParam(`fineReasons.${fine.reason}`),
      member: fine.user.name ?? fine.user.email,
    }),
  });
  return { amount, memberName: fine.user.name ?? fine.user.email };
}

/** A manual charge at the desk, e.g. for a damaged book. */
export async function addFine({
  userId,
  amountCents,
  reason,
  note,
  actorId,
}: {
  userId: string;
  amountCents: number;
  reason: "damaged" | "lost" | "overdue";
  note?: string;
  actorId: string;
}) {
  if (!Number.isInteger(amountCents) || amountCents < 1 || amountCents > 100_000) throw new LibraryError("errors.fineAmount");
  const db = await getDb();
  const member = await memberUser(db, userId);
  if (!member) throw new LibraryError("errors.notMember");
  const lib = await requireLibrarySettings(db);
  const about = note?.trim() ? stored("notify.fine.aboutNote", { note: note.trim() }) : stored("notify.fine.aboutCharge");
  const fine = await chargeFine(db, lib, { userId, amountCents, reason, note, about });
  await db.insert(activity).values({
    actorId,
    action: "fine.add",
    subjectUserId: userId,
    ...activityText("activity.fineAdd", {
      amount: money(amountCents, lib),
      reason: keyParam(`fineReasons.${reason}`),
      member: member.name ?? member.email,
    }),
  });
  return { fine, memberName: member.name ?? member.email, amount: money(amountCents, lib) };
}
