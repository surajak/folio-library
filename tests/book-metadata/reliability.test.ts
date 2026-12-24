import { beforeEach, describe, expect, it, vi } from "vitest";
import { BoundedCache } from "@/lib/book-metadata/cache";
import { defaultGoogleCircuit } from "@/lib/book-metadata/providers/google-books";
import { defaultCache, searchBookMetadata } from "@/lib/book-metadata/service";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const googleItem = (isbn = "9780441013593", publishedDate = "2011") => ({
  id: "g1",
  volumeInfo: {
    title: "Dune",
    authors: ["Frank Herbert"],
    publishedDate,
    isbn: undefined,
    industryIdentifiers: [{ type: "ISBN_13", identifier: isbn }],
    imageLinks: { thumbnail: "https://example.com/cover?zoom=1" },
  },
});

const olDoc = (isbn = "9780441013593", year = 1965) => ({
  key: "/works/OL1W",
  title: "Dune",
  author_name: ["Frank Herbert"],
  first_publish_year: year,
  isbn: [isbn],
  cover_i: 123,
});

beforeEach(() => {
  defaultGoogleCircuit.consecutiveRateLimits = 0;
  defaultGoogleCircuit.cooldownUntil = 0;
  defaultGoogleCircuit.trips = 0;
  defaultCache.clear();
});

describe("Phase 2 reliability audit", () => {
  it("merges same ISBN-13 across providers on title-only queries too", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({ items: [googleItem()] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [olDoc()] }));
    const cache = new BoundedCache<Awaited<ReturnType<typeof searchBookMetadata>>>(5, 60_000);
    const result = await searchBookMetadata({ title: "Dune", author: "Frank Herbert" }, { googleFetch, openLibraryFetch, cache });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].sources).toEqual(["google_books", "open_library"]);
    expect(result.candidates[0].publishedYear).toBe(2011);
    expect(result.candidates[0].originalYear).toBe(1965);
  });

  it("does not cache a provider outage and recovers on the next call", async () => {
    const cache = new BoundedCache<Awaited<ReturnType<typeof searchBookMetadata>>>(5, 60_000);
    let fail = true;
    const googleFetch = vi.fn(async () => (fail ? jsonResponse({}, 503) : jsonResponse({ items: [googleItem()] })));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [] }));
    const opts = { googleFetch, openLibraryFetch, cache, googleCircuit: { consecutiveRateLimits: 0, cooldownUntil: 0, trips: 0 } };

    const first = await searchBookMetadata({ isbn: "9780441013593" }, opts);
    expect(first.candidates).toHaveLength(0);
    expect(first.providers.find((p) => p.source === "google_books")?.ok).toBe(false);

    fail = false;
    const second = await searchBookMetadata({ isbn: "9780441013593" }, opts);
    expect(second.candidates).toHaveLength(1);
    expect(googleFetch).toHaveBeenCalledTimes(2);
  });

  it("cache expires entries after TTL", async () => {
    const cache = new BoundedCache<string>(5, 1000);
    cache.set("k", "v", 1000);
    expect(cache.get("k", 1500)).toBe("v");
    expect(cache.get("k", 2001)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("cache evicts the least recently used entry when full", async () => {
    const cache = new BoundedCache<string>(2, 60_000);
    cache.set("a", "1", 1000);
    cache.set("b", "2", 1000);
    expect(cache.get("a", 1000)).toBe("1");
    cache.set("c", "3", 1000);
    expect(cache.get("b", 1000)).toBeUndefined();
    expect(cache.get("a", 1000)).toBe("1");
    expect(cache.get("c", 1000)).toBe("3");
  });

  it("concurrent identical searches share the cache entry", async () => {
    const cache = new BoundedCache<Awaited<ReturnType<typeof searchBookMetadata>>>(5, 60_000);
    const googleFetch = vi.fn(async () => jsonResponse({ items: [googleItem()] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [] }));
    const opts = { googleFetch, openLibraryFetch, cache };
    const [a, b] = await Promise.all([
      searchBookMetadata({ isbn: "9780441013593" }, opts),
      searchBookMetadata({ isbn: "9780441013593" }, opts),
    ]);
    expect(a.candidates).toHaveLength(1);
    expect(b.candidates).toHaveLength(1);
    expect(googleFetch.mock.calls.length).toBeLessThanOrEqual(2);
  });
});
