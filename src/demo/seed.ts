import { sql } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { activity, books, copies, fines, holds, libraries, loans, reviews, users, type CopyCondition } from "@/lib/db/schema";
import { SEED_BOOKS } from "@/lib/db/seed-books";
import metadata from "@/lib/db/seed-metadata.json";
import { MODE, assertDemoOnly } from "@/lib/mode";
import { activityText, stored } from "@/i18n/stored";
import { overdueFineCents } from "@/lib/money";
import { generateReminders, notify } from "@/lib/reminders";
import { DEMO_USERS } from "./users";
import { resetDemoData } from "./reset";

type Meta = { isbn?: string; coverUrl?: string; pages?: number; publisher?: string };
const META = metadata as Record<string, Meta>;
const DAY = 24 * 60 * 60 * 1000;
const SEED_BASE_TIMESTAMP = Date.UTC(2026, 11, 21);
const SEED_BASE_DATE = new Date(SEED_BASE_TIMESTAMP);

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export async function seedDemo(db: DB): Promise<void> {
  assertDemoOnly("seedDemo", MODE);
  await resetDemoData(db);

  const rand = rng(42);
  const now = SEED_BASE_TIMESTAMP;
  const [library] = await db
    .insert(libraries)
    .values({
      slug: "folio",
      name: "Folio Central Library",
      code: "FOL",
      tagline: "A shared sample library",
      createdAt: new Date(now - 400 * DAY),
    })
    .returning();

  await db
    .insert(users)
    .values(DEMO_USERS.map((user) => ({ email: user.email, name: user.name, role: user.role, isDemo: true, createdAt: SEED_BASE_DATE })))
    .onConflictDoUpdate({ target: users.email, set: { name: sql`excluded.name`, role: sql`excluded.role`, isDemo: true, createdAt: sql`excluded.created_at` } });
  const people = await db.select().from(users).where(sql`is_demo = true`);
  const byEmail = new Map(people.map((person) => [person.email, person]));
  const user = (email: string) => byEmail.get(email)!;
  const memberEmails = DEMO_USERS.filter((person) => person.role === "member").map((person) => person.email);

  const bookRows = SEED_BOOKS.map((book, index) => {
    const m = META[book.title] ?? {};
    return {
      libraryId: library.id,
      title: book.title,
      author: book.author,
      genre: book.genre,
      tags: book.tags,
      publishedYear: book.year,
      description: book.description,
      isbn: m.isbn ?? null,
      coverUrl: m.coverUrl ?? null,
      pages: m.pages ?? null,
      publisher: m.publisher ?? null,
      location: `${(book.genre?.slice(0, 2).toUpperCase() || "GN")}-${String(index + 1).padStart(2, "0")}`,
      createdById: user("librarian@example.com").id,
      createdAt: new Date(now - 200 * DAY),
      updatedAt: new Date(now - 200 * DAY),
    };
  });
  const insertedBooks = await db.insert(books).values(bookRows).returning();

  const copyRows: (typeof copies.$inferInsert)[] = [];
  let barcode = 1;
  for (const book of insertedBooks) {
    const seed = SEED_BOOKS.find((item) => item.title === book.title)!;
    for (let i = 0; i < seed.copies; i++) {
      const r = rand();
      const condition: CopyCondition = r < 0.12 ? "new" : r < 0.75 ? "good" : r < 0.93 ? "fair" : "poor";
      copyRows.push({ bookId: book.id, barcode: `FOL-${String(barcode++).padStart(5, "0")}`, condition, acquiredAt: book.createdAt, createdAt: book.createdAt });
    }
  }
  copyRows.push(
    { bookId: insertedBooks[0].id, barcode: `FOL-${String(barcode++).padStart(5, "0")}`, condition: "damaged", status: "withdrawn", note: "Water damage", acquiredAt: SEED_BASE_DATE, createdAt: SEED_BASE_DATE },
    { bookId: insertedBooks[3].id, barcode: `FOL-${String(barcode++).padStart(5, "0")}`, condition: "good", status: "lost", note: "Never returned", acquiredAt: SEED_BASE_DATE, createdAt: SEED_BASE_DATE },
  );
  const insertedCopies = await db.insert(copies).values(copyRows).returning();
  const copiesByBook = new Map<string, (typeof insertedCopies)[number][]>();
  for (const copy of insertedCopies) copiesByBook.set(copy.bookId, [...(copiesByBook.get(copy.bookId) ?? []), copy]);

  const loansRows: (typeof loans.$inferInsert)[] = [];
  const cursor = new Map<string, number>();
  for (let i = 0; i < 205; i++) {
    const book = rand() < 0.45 ? insertedBooks[Math.floor(rand() * 12)] : insertedBooks[Math.floor(rand() * insertedBooks.length)];
    const available = copiesByBook.get(book.id)!;
    if (!available.length) continue;
    const idx = cursor.get(book.id) ?? 0;
    cursor.set(book.id, idx + 1);
    const borrowedAt = new Date(now - (25 + Math.floor(rand() * 120)) * DAY);
    const keptDays = rand() < 0.16 ? 15 + Math.floor(rand() * 9) : 2 + Math.floor(rand() * 12);
    loansRows.push({
      libraryId: library.id,
      bookId: book.id,
      copyId: available[idx % available.length].id,
      userId: user(memberEmails[Math.floor(rand() * memberEmails.length)]).id,
      issuedById: user("librarian@example.com").id,
      borrowedAt,
      dueAt: new Date(borrowedAt.getTime() + 14 * DAY),
      returnedAt: new Date(borrowedAt.getTime() + keptDays * DAY),
    });
  }

  const currentSpecs = [
    ["Project Hail Mary", "priya@example.com", 4], ["Project Hail Mary", "chen@example.com", 9],
    ["Dune", "maria@example.com", 3], ["Dune", "tom@example.com", 12],
    ["The Midnight Library", "member@example.com", 9], ["Neuromancer", "member@example.com", 17],
    ["Atomic Habits", "priya@example.com", 20], ["Circe", "tom@example.com", 6],
  ] as const;
  const taken = new Map<string, number>();
  for (const [title, email, daysAgo] of currentSpecs) {
    const book = insertedBooks.find((item) => item.title === title)!;
    const available = copiesByBook.get(book.id)!;
    const i = taken.get(book.id) ?? 0;
    taken.set(book.id, i + 1);
    if (!available[i]) continue;
    const borrowedAt = new Date(now - daysAgo * DAY);
    loansRows.push({ libraryId: library.id, bookId: book.id, copyId: available[i].id, userId: user(email).id, issuedById: user("librarian@example.com").id, borrowedAt, dueAt: new Date(borrowedAt.getTime() + 14 * DAY), returnedAt: null });
  }
  const insertedLoans = await db.insert(loans).values(loansRows).returning();

  const fineRows: (typeof fines.$inferInsert)[] = [];
  for (const loan of insertedLoans) {
    if (!loan.returnedAt) continue;
    const amount = overdueFineCents(library, loan.dueAt, loan.returnedAt);
    if (!amount) continue;
    fineRows.push({ libraryId: library.id, userId: loan.userId, loanId: loan.id, amountCents: amount, reason: "overdue", status: "paid", createdAt: loan.returnedAt, resolvedAt: new Date(loan.returnedAt.getTime() + 3 * DAY), resolvedById: user("librarian@example.com").id });
  }
  fineRows.push(
    { libraryId: library.id, userId: user("priya@example.com").id, amountCents: 350, reason: "damaged", status: "open", note: "Coffee stain across several pages", createdAt: new Date(now - 6 * DAY) },
    { libraryId: library.id, userId: user("priya@example.com").id, amountCents: 225, reason: "overdue", status: "open", createdAt: new Date(now - 12 * DAY) },
    { libraryId: library.id, userId: user("member@example.com").id, amountCents: 150, reason: "overdue", status: "open", createdAt: new Date(now - 20 * DAY) },
  );
  await db.insert(fines).values(fineRows);

  const popular = insertedBooks.find((book) => book.title === "Project Hail Mary")!;
  const [ready] = await db.insert(holds).values({ libraryId: library.id, bookId: popular.id, userId: user("maria@example.com").id, status: "ready", readyAt: new Date(now - DAY), expiresAt: new Date(now + 4 * DAY), createdAt: new Date(now - 9 * DAY) }).returning();
  await db.insert(holds).values([
    { libraryId: library.id, bookId: popular.id, userId: user("member@example.com").id, status: "waiting", createdAt: new Date(now - 3 * DAY) },
    { libraryId: library.id, bookId: popular.id, userId: user("aisha@example.com").id, status: "waiting", createdAt: new Date(now - 2 * DAY) },
  ]);
  await notify(db, { userId: ready.userId, libraryId: library.id, kind: "hold_ready", title: stored("notify.holdReady.title", { title: popular.title }), body: stored("notify.holdReady.body", { library: library.name, date: ready.expiresAt! }), href: `/books/${popular.id}`, createdAt: SEED_BASE_DATE, dedupeKey: `hold_ready:${ready.id}` });

  const reviewLines = [
    "Couldn't put it down. Finished it in a weekend.", "Slow start, but the last third is fantastic.",
    "A classic for a reason. Glad I finally read it.", "Beautifully written and surprisingly moving.",
    "Great book-club pick, lots to talk about.", "Smart, thought-provoking and very readable.",
  ];
  const reviewRows: (typeof reviews.$inferInsert)[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < 70; i++) {
    const book = insertedBooks[Math.floor(rand() * insertedBooks.length)];
    const person = byEmail.get(memberEmails[Math.floor(rand() * memberEmails.length)])!;
    const key = `${book.id}:${person.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    reviewRows.push({ bookId: book.id, userId: person.id, rating: rand() < 0.15 ? 3 : rand() < 0.5 ? 4 : 5, body: reviewLines[Math.floor(rand() * reviewLines.length)], createdAt: new Date(now - Math.floor(rand() * 90) * DAY) });
  }
  await db.insert(reviews).values(reviewRows);

  const events: (typeof activity.$inferInsert)[] = [];
  const names = new Map(people.map((person) => [person.id, person.name ?? person.email]));
  for (const loan of insertedLoans) {
    events.push({ libraryId: library.id, actorId: loan.issuedById ?? loan.userId, action: "loan.borrow", bookId: loan.bookId, subjectUserId: loan.userId, ...activityText("activity.borrowSimple", { member: names.get(loan.userId), title: insertedBooks.find((book) => book.id === loan.bookId)?.title ?? "Book" }), createdAt: loan.borrowedAt });
  }
  await db.insert(activity).values(events);
  await generateReminders(db, new Date(now));
}

export async function seedDemoIfEmpty(db: DB): Promise<void> {
  assertDemoOnly("seedDemoIfEmpty", MODE);
  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(books);
  if (count === 0) await seedDemo(db);
}
