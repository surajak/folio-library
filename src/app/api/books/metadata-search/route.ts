import { NextResponse } from "next/server";
import { z } from "zod";
import { searchBookMetadata } from "@/lib/book-metadata/service";
import { can } from "@/lib/permissions";
import { getCurrentUser } from "@/lib/session";

const Body = z.object({
  isbn: z.string().max(40).optional(),
  title: z.string().max(300).optional(),
  author: z.string().max(300).optional(),
  text: z.string().max(300).optional(),
});

/**
 * Auth-gated book metadata search across Google Books and Open Library.
 * Returns ranked candidates, confidence, edition data and provider health.
 * No database writes; saving stays an explicit librarian action in Add Book.
 */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user || !can(user.role, "books:manage")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = Body.safeParse(await req.json().catch(() => ({})));
  if (!body.success) return NextResponse.json({ error: "Invalid request" }, { status: 400 });

  const { isbn, title, author, text } = body.data;
  if (!isbn?.trim() && !title?.trim() && !text?.trim()) {
    return NextResponse.json({ error: "Enter an ISBN or a title first." }, { status: 400 });
  }

  // Free-text queries search title and author together (e.g. "dune frank herbert").
  const result = await searchBookMetadata(text?.trim() ? { isbn, title, author, text: text.trim() } : { isbn, title, author });
  return NextResponse.json(result);
}
