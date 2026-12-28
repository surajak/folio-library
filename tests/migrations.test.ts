import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { seedLegacyTenantData } from "./helpers/single-library";

// Runs the real SQL migration files in order over data in the original (single-library)
// shape, to prove the multi-library migration is safe on a database that already has data.
const dir = path.resolve(__dirname, "../drizzle");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
// The 0006 tests seed legacy data into `memberships`, so they must run every migration
// before 0006, seed, then apply 0006 and whatever follows it. Targeting the file by name
// keeps this correct as later migrations are added.
const i006 = files.findIndex((f) => f.startsWith("0006"));
const run = async (db: PGlite, file: string) => {
  for (const statement of fs.readFileSync(path.join(dir, file), "utf8").split("--> statement-breakpoint")) {
    if (statement.trim()) await db.exec(statement);
  }
};

describe("migrations", () => {
  it("0006 drops memberships without losing roles", async () => {
    const db = new PGlite();
    await run(db, files[0]);
    for (const file of files.slice(1, i006)) await run(db, file);
    await seedLegacyTenantData(db);
    for (const file of files.slice(i006)) await run(db, file);

    const one = async <T,>(q: string) => (await db.query<T>(q)).rows;
    expect(await one<{ email: string; role: string | null }>(
      `select email, role from users order by email`,
    )).toEqual([
      { email: "admin@test.local", role: "admin" },
      { email: "reader@test.local", role: "librarian" },
      { email: "unlinked@test.local", role: null },
    ]);

    expect(await one<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name = 'memberships'`,
    )).toEqual([]);

    expect(await one<{ id: string; name: string }>(`select id, name from libraries`)).toEqual([
      { id: "10000000-0000-0000-0000-000000000001", name: "Retained Library" },
    ]);
    expect(await one<{ id: string }>(`select id from books order by id`)).toEqual([
      { id: "40000000-0000-0000-0000-000000000001" },
    ]);
    expect(await one<{ id: string; book_id: string }>(
      `select c.id, c.book_id from copies c order by c.id`,
    )).toEqual([
      { id: "50000000-0000-0000-0000-000000000001", book_id: "40000000-0000-0000-0000-000000000001" },
      { id: "50000000-0000-0000-0000-000000000003", book_id: "40000000-0000-0000-0000-000000000001" },
    ]);
    expect(await one<{ id: string; book_id: string; copy_id: string }>(
      `select id, book_id, copy_id from loans order by id`,
    )).toEqual([{
      id: "60000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
      copy_id: "50000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; loan_id: string | null }>(
      `select id, loan_id from fines order by id`,
    )).toEqual([{
      id: "70000000-0000-0000-0000-000000000001",
      loan_id: "60000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; book_id: string }>(
      `select id, book_id from holds order by id`,
    )).toEqual([{
      id: "80000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; book_id: string | null }>(
      `select id, book_id from activity order by id`,
    )).toEqual([{
      id: "90000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; book_id: string }>(
      `select id, book_id from reviews order by id`,
    )).toEqual([{
      id: "a0000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
    }]);

    await db.close();
  });

  it("0006 preserves retained data", async () => {
    const db = new PGlite();
    await run(db, files[0]);
    for (const file of files.slice(1, i006)) await run(db, file);
    await seedLegacyTenantData(db);
    for (const file of files.slice(i006)) await run(db, file);

    const one = async <T,>(q: string) => (await db.query<T>(q)).rows;
    for (const table of ["books", "loans", "holds", "fines", "notifications", "activity", "invitations"]) {
      const columns = await one<{ column_name: string }>(
        `select column_name from information_schema.columns where table_schema = 'public' and table_name = '${table}' and column_name = 'library_id'`,
      );
      expect(columns).toEqual([]);
    }

    expect(await one<{ id: string }>(`select id from loans order by id`)).toEqual([{ id: "60000000-0000-0000-0000-000000000001" }]);
    expect(await one<{ id: string }>(`select id from fines order by id`)).toEqual([{ id: "70000000-0000-0000-0000-000000000001" }]);
    expect(await one<{ id: string }>(`select id from holds order by id`)).toEqual([{ id: "80000000-0000-0000-0000-000000000001" }]);
    expect(await one<{ id: string }>(`select id from reviews order by id`)).toEqual([{ id: "a0000000-0000-0000-0000-000000000001" }]);
    expect(await one<{ id: string }>(`select id from activity order by id`)).toEqual([{ id: "90000000-0000-0000-0000-000000000001" }]);
    expect(await one<{ id: string }>(`select id from books order by id`)).toEqual([{ id: "40000000-0000-0000-0000-000000000001" }]);

    const index = await one<{ indexdef: string }>(
      `select indexdef from pg_indexes where schemaname = 'public' and indexname = 'invitations_active_email_idx'`,
    );
    expect(index).toHaveLength(1);
    expect(index[0].indexdef).toContain("UNIQUE");
    expect(index[0].indexdef).toContain("(email)");
    expect(index[0].indexdef).toContain("status = 'active'::invitation_status");

    await db.close();
  });

  it("upgrades an existing single-library database without losing data", async () => {
    const db = new PGlite();
    await run(db, files[0]);

    // Data as the first version of the app stored it.
    await db.exec(`
      insert into users (id, email, name, role) values
        ('00000000-0000-0000-0000-00000000000a', 'admin@test.local', 'Ada', 'admin'),
        ('00000000-0000-0000-0000-00000000000b', 'reader@test.local', 'Ben', 'member'),
        ('00000000-0000-0000-0000-00000000000c', 'other@test.local', 'Cy', 'member');
      insert into books (id, title, author, total_copies) values
        ('00000000-0000-0000-0000-0000000000b1', 'Two Copies', 'A', 2),
        ('00000000-0000-0000-0000-0000000000b2', 'One Copy', 'B', 1);
      insert into loans (book_id, user_id, borrowed_at, due_at, returned_at) values
        ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', now() - interval '20 days', now() - interval '6 days', now() - interval '3 days'),
        ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', now() - interval '5 days', now() + interval '9 days', null),
        ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000c', now() - interval '2 days', now() + interval '12 days', null);
      insert into holds (book_id, user_id) values ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-00000000000c');
      insert into activity (action, message) values ('book.create', 'Added a book');
    `);

    for (const file of files.slice(1)) await run(db, file);

    const one = async <T,>(q: string) => (await db.query<T>(q)).rows;
    expect(await one(`select name, code from libraries`)).toEqual([{ name: "Folio Central Library", code: "CEN" }]);
    expect(await one(`select name, role from users order by name`)).toEqual([
      { name: "Ada", role: "admin" },
      { name: "Ben", role: "member" },
      { name: "Cy", role: "member" },
    ]);
    // One copy row per counted copy, with barcodes.
    expect(await one(`select b.title, count(c.*)::int as n from books b join copies c on c.book_id = b.id group by b.title order by b.title`)).toEqual([
      { title: "One Copy", n: 1 },
      { title: "Two Copies", n: 2 },
    ]);
    expect(await one(`select barcode from copies order by barcode limit 1`)).toEqual([{ barcode: "CEN-00001" }]);
    // Every loan has a copy, and the two open loans are on different copies.
    expect(await one(`select count(*)::int as n from loans where copy_id is null`)).toEqual([{ n: 0 }]);
    expect(await one(`select count(distinct copy_id)::int as n from loans where returned_at is null`)).toEqual([{ n: 2 }]);
    expect(await one(`select count(*)::int as n from holds`)).toEqual([{ n: 1 }]);
    expect(await one(`select count(*)::int as n from activity`)).toEqual([{ n: 1 }]);
    // The old columns are gone.
    const cols = await one<{ column_name: string }>(`select column_name from information_schema.columns where table_name in ('users', 'books')`);
    expect(cols.map((c) => c.column_name)).not.toContain("total_copies");
    await db.close();
  });

  it("0007 converts currency and policy without touching recorded fines", async () => {
    const db = new PGlite();
    await run(db, files[0]);
    for (const file of files.slice(1, i006 + 1)) await run(db, file);

    // A library still on the old currency with custom policy values, plus one recorded fine.
    await db.exec(`
      insert into users (id, email, name) values
        ('00000000-0000-0000-0000-0000000000aa', 'member@test.local', 'Mem');
      insert into libraries (id, name, slug, code, currency, fine_per_day_cents, max_fine_cents, lost_item_fee_cents, block_at_cents)
      values ('10000000-0000-0000-0000-0000000000aa', 'Old Library', 'old', 'OLD', 'USD', 25, 1000, 2000, 500);
      insert into fines (id, user_id, amount_cents, reason)
      values ('70000000-0000-0000-0000-0000000000aa', '00000000-0000-0000-0000-0000000000aa', 12345, 'overdue');
    `);

    await run(db, files.find((file) => file.startsWith("0007"))!);

    const one = async <T,>(q: string) => (await db.query<T>(q)).rows;
    expect(await one<{ currency: string; fine_per_day_cents: number; max_fine_cents: number; lost_item_fee_cents: number; block_at_cents: number }>(
      `select currency, fine_per_day_cents, max_fine_cents, lost_item_fee_cents, block_at_cents from libraries`,
    )).toEqual([{ currency: "INR", fine_per_day_cents: 2500, max_fine_cents: 100000, lost_item_fee_cents: 200000, block_at_cents: 50000 }]);

    // The recorded fine is untouched: no conversion, rescaling or recalculation.
    expect(await one<{ amount_cents: number }>(`select amount_cents from fines`)).toEqual([{ amount_cents: 12345 }]);

    await db.close();
  });

  it("creates no phantom library on an empty database", async () => {
    const db = new PGlite();
    for (const file of files) await run(db, file);
    expect((await db.query(`select * from libraries`)).rows).toHaveLength(0);
    await db.close();
  });

  it("0008 adds borrow requests and notification kinds without changing existing tables", async () => {
    const db = new PGlite();
    for (const file of files) await run(db, file);

    const one = async <T,>(q: string) => (await db.query<T>(q)).rows;
    const columns = await one<{ column_name: string }>(
      `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'borrow_requests' order by column_name`,
    );
    expect(columns.map((column) => column.column_name)).toEqual([
      "book_id",
      "close_reason",
      "closed_at",
      "closed_by_id",
      "copy_id",
      "created_at",
      "expires_at",
      "id",
      "requested_days",
      "status",
      "user_id",
    ]);

    const defaults = await one<{ column_name: string; column_default: string | null; is_nullable: string }>(
      `select column_name, column_default, is_nullable from information_schema.columns where table_schema = 'public' and table_name = 'borrow_requests' and column_name in ('status', 'created_at', 'expires_at') order by column_name`,
    );
    expect(defaults).toEqual([
      { column_name: "created_at", column_default: "now()", is_nullable: "NO" },
      { column_name: "expires_at", column_default: null, is_nullable: "NO" },
      { column_name: "status", column_default: "'pending'::borrow_request_status", is_nullable: "NO" },
    ]);

    const statusValues = await one<{ enumlabel: string }>(
      `select enumlabel from pg_enum join pg_type on pg_enum.enumtypid = pg_type.oid where pg_type.typname = 'borrow_request_status' order by enumsortorder`,
    );
    expect(statusValues.map((value) => value.enumlabel)).toEqual(["pending", "fulfilled", "withdrawn", "expired"]);

    const notificationValues = await one<{ enumlabel: string }>(
      `select enumlabel from pg_enum join pg_type on pg_enum.enumtypid = pg_type.oid where pg_type.typname = 'notification_kind' order by enumsortorder`,
    );
    expect(notificationValues.map((value) => value.enumlabel)).toEqual([
      "due_soon",
      "overdue",
      "hold_ready",
      "fine",
      "request_fulfilled",
      "request_withdrawn",
      "request_expired",
      "return_confirmed",
      "return_withdrawn",
      "return_expired",
      "new_arrival",
    ]);

    expect(await one<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' and table_name in ('libraries', 'users', 'books', 'copies', 'loans', 'holds', 'fines', 'notifications', 'activity') order by table_name`,
    ).then((rows) => rows.map((row) => row.table_name))).toEqual([
      "activity",
      "books",
      "copies",
      "fines",
      "holds",
      "libraries",
      "loans",
      "notifications",
      "users",
    ]);

    await db.close();
  });

  it("adds invitations without changing existing rows", async () => {
    const db = new PGlite();
    for (const file of files) await run(db, file);
    const before = (await db.query<{ n: number }>(`select count(*)::int as n from libraries`)).rows;
    const cols = (await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'invitations' order by column_name`)).rows;
    expect(cols.map((c) => c.column_name)).toEqual(expect.arrayContaining([
      "id", "email", "role", "status", "expires_at",
      "created_by", "claimed_by", "claimed_at", "created_at", "updated_at",
    ]));
    expect((await db.query(`select status from invitations`)).rows).toEqual([]);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from libraries`)).rows).toEqual(before);
    await db.close();
  });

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
    expect(kinds.map((k) => k.enumlabel).slice(-4)).toEqual([
      "return_confirmed",
      "return_withdrawn",
      "return_expired",
      "new_arrival",
    ]);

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
});
