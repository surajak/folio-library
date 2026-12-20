import type { PGlite } from "@electric-sql/pglite";

export async function seedLegacyTenantData(db: PGlite): Promise<void> {
  await db.exec(`
    insert into libraries (id, name, slug, code, created_at) values
      ('10000000-0000-0000-0000-000000000001', 'Folio Central Library', 'central', 'CEN', '2020-01-01T00:00:00Z'),
      ('10000000-0000-0000-0000-000000000002', 'Folio Branch Library', 'branch', 'BRN', '2020-01-02T00:00:00Z'),
      ('10000000-0000-0000-0000-000000000003', 'Folio Satellite Library', 'satellite', 'SAT', '2020-01-03T00:00:00Z');
    insert into users (id, email, name, is_demo, created_at) values
      ('20000000-0000-0000-0000-000000000001', 'admin@test.local', 'Admin', false, '2020-01-01T00:00:00Z'),
      ('20000000-0000-0000-0000-000000000002', 'reader@test.local', 'Reader', false, '2020-01-01T00:00:00Z'),
      ('20000000-0000-0000-0000-000000000003', 'unlinked@test.local', 'Unlinked', false, '2020-01-01T00:00:00Z');
    insert into memberships (id, library_id, user_id, role, created_at) values
      ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'admin', '2020-01-01T00:00:00Z'),
      ('30000000-0000-0000-0000-000000000002', '10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', 'librarian', '2020-01-01T00:00:00Z'),
      ('30000000-0000-0000-0000-000000000003', '10000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000001', 'member', '2020-01-01T00:00:00Z'),
      ('30000000-0000-0000-0000-000000000004', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', 'member', '2020-01-01T00:00:00Z');
  `);
}
