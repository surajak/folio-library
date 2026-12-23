import { eq } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { users, type Role } from "@/lib/db/schema";
import { MODE, assertDemoOnly } from "@/lib/mode";

export async function addPerson(db: DB, input: { email: string; name?: string; role: Role }) {
  assertDemoOnly("addPerson", MODE);
  const email = input.email.trim().toLowerCase();
  let [person] = await db
    .select()
    .from(users)
    .where(eq(users.email, email));
  if (!person) {
    [person] = await db
      .insert(users)
      .values({ email, name: input.name?.trim() || null, role: input.role, isDemo: true })
      .returning();
  } else {
    [person] = await db
      .update(users)
      .set({ name: input.name?.trim() || person.name, role: person.role ?? input.role, isDemo: true })
      .where(eq(users.id, person.id))
      .returning();
  }
  return person;
}
