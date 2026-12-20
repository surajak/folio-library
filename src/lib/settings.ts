import "server-only";
import { asc } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { libraries, type Library } from "@/lib/db/schema";

export async function getLibrarySettings(db: DB): Promise<Library | null> {
  const [library] = await db.select().from(libraries).orderBy(asc(libraries.createdAt)).limit(1);
  return library ?? null;
}
