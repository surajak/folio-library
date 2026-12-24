import { describe, expect, it, vi } from "vitest";
import { googleBooksQuery } from "@/lib/book-metadata/providers/google-books";
import { mapOpenLibraryDoc, searchOpenLibrary } from "@/lib/book-metadata/providers/open-library";
import { searchBookMetadata } from "@/lib/book-metadata/service";
import { BoundedCache } from "@/lib/book-metadata/cache";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** Builds a realistic Open Library work doc with many editions, requested ISBN at a high index. */
function workDocWithDistantIsbn(requested: string) {
  const isbn = ["9781402523809", "9780575122796", "9780340822546"];
  for (let i = 0; i < 80; i++) isbn.push(`999${String(i).padStart(10, "0")}`);
  isbn.push(requested);
  return {
    key: "/works/OL1W",
    title: "Dune",
    author_name: ["Frank Herbert"],
    first_publish_year: 1965,
    isbn,
    cover_i: 11481354,
  };
}

describe("exact ISBN edition matching", () => {
  it("prefers the requested ISBN when it appears at a high index in a large ISBN array", () => {
    const doc = workDocWithDistantIsbn("9780441172719");
    const mapped = mapOpenLibraryDoc(doc, "9780441172719");
    expect(mapped?.isbn13).toBe("9780441172719");
    expect(mapped?.editionKey).toBe("9780441172719");
    expect(mapped?.publishedYear).toBeNull();
    expect(mapped?.originalYear).toBe(1965);
  });

  it("does not choose an arbitrary ISBN when the requested ISBN is absent", () => {
    const doc = workDocWithDistantIsbn("9780441172719");
    const mapped = mapOpenLibraryDoc(doc, "9780441013593");
    expect(mapped?.isbn13).not.toBe("9780441013593");
    expect(mapped?.isbn13).toBe("9781402523809");
  });

  it("gives exact-isbn confidence for the requested ISBN through the service", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({}, 429));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [workDocWithDistantIsbn("9780441172719")] }));
    const cache = new BoundedCache<Awaited<ReturnType<typeof searchBookMetadata>>>(5, 60_000);
    const result = await searchBookMetadata(
      { isbn: "978-0441172719", title: "Dune", author: "Frank Herbert" },
      { googleFetch, openLibraryFetch, cache },
    );
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].isbn13).toBe("9780441172719");
    expect(result.candidates[0].confidence).toBe("exact-isbn");
    expect(result.candidates[0].originalYear).toBe(1965);
    expect(result.candidates[0].publishedYear).toBeNull();
    expect(result.providers.find((p) => p.source === "google_books")?.ok).toBe(false);
    expect(result.providers.find((p) => p.source === "open_library")?.ok).toBe(true);
  });

  it("does not label a different edition as exact-isbn", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({}, 429));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [workDocWithDistantIsbn("9780441172719")] }));
    const cache = new BoundedCache<Awaited<ReturnType<typeof searchBookMetadata>>>(5, 60_000);
    const result = await searchBookMetadata(
      { isbn: "9780441013593", title: "Dune", author: "Frank Herbert" },
      { googleFetch, openLibraryFetch, cache },
    );
    expect(result.candidates[0].confidence).not.toBe("exact-isbn");
  });

  it("passes the requested ISBN to the Open Library adapter", async () => {
    let requestedUrl = "";
    const fetchImpl = vi.fn(async (url: string) => {
      requestedUrl = url;
      return jsonResponse({ docs: [workDocWithDistantIsbn("9780441172719")] });
    });
    const outcome = await searchOpenLibrary({ isbn: "978-0441172719" }, { fetchImpl });
    expect(requestedUrl).toContain("isbn=9780441172719");
    expect(outcome.results[0].isbn13).toBe("9780441172719");
  });
});

describe("Google Books query construction", () => {
  it("uses ISBN-only lookup when ISBN is supplied alongside title and author", () => {
    expect(googleBooksQuery({ isbn: "978-0441172719", title: "Dune", author: "Frank Herbert" })).toBe("isbn:9780441172719");
    expect(googleBooksQuery({ isbn: "9780441172719" })).toBe("isbn:9780441172719");
  });

  it("retains title, author and title+author queries when ISBN is absent", () => {
    expect(googleBooksQuery({ title: "Dune" })).toBe("intitle:Dune");
    expect(googleBooksQuery({ title: "Dune", author: "Frank Herbert" })).toBe("intitle:Dune+inauthor:Frank Herbert");
  });
});
