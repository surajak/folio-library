import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { seedLegacyTenantData } from "./helpers/single-library";

// Runs the real SQL migration files in order over data in the original (single-library)
// shape, to prove the multi-library migration is safe on a database that already has data.
const dir = path.resolve(__dirname, "../drizzle");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const run = async (db: PGlite, file: string) => {
  for (const statement of fs.readFileSync(path.join(dir, file), "utf8").split("--> statement-breakpoint")) {
    if (statement.trim()) await db.exec(statement);
  }
};

describe("migrations", () => {
  it("0006 drops memberships without losing roles", async () => {
    const db = new PGlite();
    await run(db, files[0]);
    for (const file of files.slice(1, -1)) await run(db, file);
    await seedLegacyTenantData(db);
    await run(db, files.at(-1)!);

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
    expect(await one<{ id: string; library_id: string }>(`select id, library_id from books order by id`)).toEqual([
      { id: "40000000-0000-0000-0000-000000000001", library_id: "10000000-0000-0000-0000-000000000001" },
    ]);
    expect(await one<{ id: string; book_id: string; book_library_id: string | null }>(
      `select c.id, c.book_id, b.library_id as book_library_id from copies c left join books b on b.id = c.book_id order by c.id`,
    )).toEqual([
      { id: "50000000-0000-0000-0000-000000000001", book_id: "40000000-0000-0000-0000-000000000001", book_library_id: "10000000-0000-0000-0000-000000000001" },
      { id: "50000000-0000-0000-0000-000000000003", book_id: "40000000-0000-0000-0000-000000000001", book_library_id: "10000000-0000-0000-0000-000000000001" },
    ]);
    expect(await one<{ id: string; library_id: string; book_id: string; copy_id: string; book_library_id: string | null; copy_book_id: string | null }>(
      `select l.id, l.library_id, l.book_id, l.copy_id, b.library_id as book_library_id, c.book_id as copy_book_id from loans l left join books b on b.id = l.book_id left join copies c on c.id = l.copy_id order by l.id`,
    )).toEqual([{
      id: "60000000-0000-0000-0000-000000000001",
      library_id: "10000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
      copy_id: "50000000-0000-0000-0000-000000000001",
      book_library_id: "10000000-0000-0000-0000-000000000001",
      copy_book_id: "40000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; library_id: string; loan_id: string | null; loan_library_id: string | null }>(
      `select f.id, f.library_id, f.loan_id, l.library_id as loan_library_id from fines f left join loans l on l.id = f.loan_id order by f.id`,
    )).toEqual([{
      id: "70000000-0000-0000-0000-000000000001",
      library_id: "10000000-0000-0000-0000-000000000001",
      loan_id: "60000000-0000-0000-0000-000000000001",
      loan_library_id: "10000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; library_id: string; book_id: string; book_library_id: string | null }>(
      `select h.id, h.library_id, h.book_id, b.library_id as book_library_id from holds h left join books b on b.id = h.book_id order by h.id`,
    )).toEqual([{
      id: "80000000-0000-0000-0000-000000000001",
      library_id: "10000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
      book_library_id: "10000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; library_id: string; book_id: string | null; book_library_id: string | null }>(
      `select a.id, a.library_id, a.book_id, b.library_id as book_library_id from activity a left join books b on b.id = a.book_id order by a.id`,
    )).toEqual([{
      id: "90000000-0000-0000-0000-000000000001",
      library_id: "10000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
      book_library_id: "10000000-0000-0000-0000-000000000001",
    }]);
    expect(await one<{ id: string; book_id: string; book_library_id: string | null }>(
      `select r.id, r.book_id, b.library_id as book_library_id from reviews r left join books b on b.id = r.book_id order by r.id`,
    )).toEqual([{
      id: "a0000000-0000-0000-0000-000000000001",
      book_id: "40000000-0000-0000-0000-000000000001",
      book_library_id: "10000000-0000-0000-0000-000000000001",
    }]);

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
    expect(await one(`select count(*)::int as n from loans where copy_id is null or library_id is null`)).toEqual([{ n: 0 }]);
    expect(await one(`select count(distinct copy_id)::int as n from loans where returned_at is null`)).toEqual([{ n: 2 }]);
    expect(await one(`select count(*)::int as n from holds where library_id is not null`)).toEqual([{ n: 1 }]);
    expect(await one(`select count(*)::int as n from activity where library_id is not null`)).toEqual([{ n: 1 }]);
    // The old columns are gone.
    const cols = await one<{ column_name: string }>(`select column_name from information_schema.columns where table_name in ('users', 'books')`);
    expect(cols.map((c) => c.column_name)).not.toContain("total_copies");
    await db.close();
  });

  it("creates no phantom library on an empty database", async () => {
    const db = new PGlite();
    for (const file of files) await run(db, file);
    expect((await db.query(`select * from libraries`)).rows).toHaveLength(0);
    await db.close();
  });

  it("adds invitations without changing existing rows", async () => {
    const db = new PGlite();
    for (const file of files) await run(db, file);
    const before = (await db.query<{ n: number }>(`select count(*)::int as n from libraries`)).rows;
    const cols = (await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'invitations' order by column_name`)).rows;
    expect(cols.map((c) => c.column_name)).toEqual(expect.arrayContaining([
      "id", "library_id", "email", "role", "status", "expires_at",
      "created_by", "claimed_by", "claimed_at", "created_at", "updated_at",
    ]));
    expect((await db.query(`select status from invitations`)).rows).toEqual([]);
    expect((await db.query<{ n: number }>(`select count(*)::int as n from libraries`)).rows).toEqual(before);
    await db.close();
  });
});
