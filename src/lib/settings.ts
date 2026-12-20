import "server-only";
import { asc } from "drizzle-orm";
import type { DB } from "@/lib/db/client";
import { libraries, type Library } from "@/lib/db/schema";

type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];

export async function getLibrarySettings(db: DB | Tx): Promise<Library | null> {
  const [library] = await db.select().from(libraries).orderBy(asc(libraries.createdAt), asc(libraries.id)).limit(1);
  return library ?? null;
}
