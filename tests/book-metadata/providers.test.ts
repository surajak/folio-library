import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCircuitBreaker, isCoolingDown, recordRateLimit } from "@/lib/book-metadata/circuit-breaker";
import { BoundedCache } from "@/lib/book-metadata/cache";
import { defaultGoogleCircuit, googleBooksQuery, googleCoverUrl, mapGoogleItem, searchGoogleBooks } from "@/lib/book-metadata/providers/google-books";
import { searchOpenLibrary } from "@/lib/book-metadata/providers/open-library";
import { defaultCache, mergeSameEdition, searchBookMetadata } from "@/lib/book-metadata/service";
import type { MetadataProviderResult } from "@/lib/book-metadata/types";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const googleItem = (infoOverrides: Record<string, unknown> = {}) => ({
  id: "g1",
  volumeInfo: {
    title: "Dune",
    authors: ["Frank Herbert"],
    publishedDate: "1965",
    publisher: "Chilton Books",
    pageCount: 412,
    language: "en",
    description: "Desert planet epic",
    categories: ["Science Fiction"],
    industryIdentifiers: [{ type: "ISBN_13", identifier: "9780441013593" }],
    imageLinks: { smallThumbnail: "http://example.com/cover?zoom=1" },
    ...infoOverrides,
  },
});

const olDoc = (overrides: Record<string, unknown> = {}) => ({
  key: "/works/OL1W",
  title: "Dune",
  author_name: ["Frank Herbert"],
  first_publish_year: 1965,
  isbn: ["9780441013593"],
  cover_i: 123,
  publisher: ["Ace"],
  number_of_pages_median: 412,
  subject: ["Science fiction"],
  ...overrides,
});

beforeEach(() => {
  // Reset shared singletons between tests so provider state cannot leak.
  defaultGoogleCircuit.consecutiveRateLimits = 0;
  defaultGoogleCircuit.cooldownUntil = 0;
  defaultGoogleCircuit.trips = 0;
  defaultCache.clear();
});

describe("Google Books provider", () => {
  it("builds an ISBN-first query and upgrades cover URLs", () => {
    expect(googleBooksQuery({ isbn: "9780441013593", title: "Dune", author: "Frank Herbert" })).toBe("isbn:9780441013593");
    expect(googleBooksQuery({ text: "Dune - Frank Herbert" })).toBe("dune frank herbert");
    const mapped = mapGoogleItem(googleItem());
    expect(mapped?.coverUrl).toBe("https://example.com/cover?zoom=1");
    expect(mapped?.isbn13).toBe("9780441013593");
    expect(mapped?.publishedYear).toBe(1965);
    expect(googleCoverUrl({ thumbnail: "http://example.com/cover?zoom=0&edge=curl" })).toBe("https://example.com/cover?zoom=1&edge=curl");
  });

  it("retries 429 responses and trips the circuit breaker after three consecutive rate limits", async () => {
    const circuit = createCircuitBreaker();
    const fetchImpl = vi.fn(async () => jsonResponse({}, 429));
    const sleep = vi.fn(async () => {});
    const statuses = [];
    for (let i = 0; i < 3; i++) {
      const outcome = await searchGoogleBooks({ title: "Dune" }, { fetchImpl, circuit, sleep });
      statuses.push(outcome.status);
    }
    expect(statuses).toEqual(["rate-limited", "cooldown", "cooldown"]);
    expect(isCoolingDown(circuit)).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    const skipped = await searchGoogleBooks({ title: "Dune" }, { fetchImpl, circuit, sleep });
    expect(skipped.status).toBe("cooldown");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("recovers after cooldown and resets consecutive 429s on success", async () => {
    const circuit = createCircuitBreaker();
    recordRateLimit(circuit);
    recordRateLimit(circuit);
    const fetchImpl = vi.fn(async () => jsonResponse({ items: [googleItem()] }));
    const outcome = await searchGoogleBooks({ title: "Dune" }, { fetchImpl, circuit });
    expect(outcome.status).toBe("ok");
    expect(circuit.consecutiveRateLimits).toBe(0);
  });

  it("reports timeouts gracefully", async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
    });
    const outcome = await searchGoogleBooks({ title: "Dune" }, { fetchImpl, timeoutMs: 10 });
    expect(outcome.status).toBe("timeout");
    expect(outcome.results).toEqual([]);
  });
});

describe("Open Library provider", () => {
  it("maps search docs with first_publish_year kept as originalYear", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ docs: [olDoc()] }));
    const outcome = await searchOpenLibrary({ isbn: "9780441013593" }, { fetchImpl });
    expect(outcome.status).toBe("ok");
    expect(outcome.results[0].publishedYear).toBeNull();
    expect(outcome.results[0].originalYear).toBe(1965);
  });

  it("reports timeouts and errors without throwing", async () => {
    const timeout = vi.fn(async () => {
      throw Object.assign(new Error("timeout"), { name: "AbortError" });
    });
    expect((await searchOpenLibrary({ title: "Dune" }, { fetchImpl: timeout })).status).toBe("timeout");
    const fail = vi.fn(async () => jsonResponse({}, 503));
    expect((await searchOpenLibrary({ title: "Dune" }, { fetchImpl: fail })).status).toBe("error");
  });

  it("requests language and maps MARC codes to canonical ones", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      return jsonResponse({
        docs: [
          olDoc({ language: ["mar", "eng"] }),
          olDoc({ key: "/works/OL2W", title: "हिंदी पुस्तक", isbn: [], language: ["hin"] }),
        ],
      });
    });
    const outcome = await searchOpenLibrary({ title: "Dune" }, { fetchImpl });
    expect(urls[0]).toContain("language");
    expect(outcome.results[0].language).toBe("mr");
    expect(outcome.results[1].language).toBe("hi");
  });
});

describe("metadata orchestration", () => {
  it("searches free text across all fields", async () => {
    const urls: string[] = [];
    const googleFetch = vi.fn(async (url: string) => {
      urls.push(url);
      return jsonResponse({ items: [googleItem()] });
    });
    const openLibraryFetch = vi.fn(async (url: string) => {
      urls.push(url);
      return jsonResponse({ docs: [olDoc()] });
    });
    const result = await searchBookMetadata({ text: "dune frank herbert" }, { googleFetch, openLibraryFetch });
    expect(urls.find((u) => u.includes("googleapis"))).toContain("q=dune+frank+herbert");
    expect(urls.find((u) => u.includes("openlibrary"))).toContain("q=dune+frank+herbert");
    expect(result.candidates[0].sources).toEqual(["google_books", "open_library"]);
    expect(result.candidates[0].matchedOn).toBe("title");
    // No author field was given, so the match is never presented as high confidence.
    expect(result.candidates[0].confidence).toBe("medium");
  });

  it("keeps high confidence when the author is given explicitly", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({ items: [googleItem()] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [] }));
    const titleOnly = await searchBookMetadata({ title: "Dune" }, { googleFetch, openLibraryFetch });
    expect(titleOnly.candidates[0].confidence).toBe("medium");
    const withAuthor = await searchBookMetadata({ title: "Dune", author: "Frank Herbert" }, { googleFetch, openLibraryFetch });
    expect(withAuthor.candidates[0].confidence).toBe("high");
  });

  it("runs both providers concurrently and merges same ISBN-13 with Google's edition year", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({ items: [googleItem({ publishedDate: "2011" })] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [olDoc()] }));
    const result = await searchBookMetadata({ isbn: "9780441013593" }, { googleFetch, openLibraryFetch });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].sources).toEqual(["google_books", "open_library"]);
    expect(result.candidates[0].publishedYear).toBe(2011);
    expect(result.candidates[0].originalYear).toBe(1965);
    expect(result.candidates[0].confidence).toBe("exact-isbn");
    expect(result.providers.every((p) => p.ok)).toBe(true);
  });

  it("uses Open Library originalYear only as originalYear when Google has no edition year", async () => {
    const google: MetadataProviderResult = {
      source: "google_books", externalId: "g1", title: "Dune", authors: ["Frank Herbert"],
      isbn13: "9780441013593", publishedYear: null, coverUrl: "https://example.com/c.jpg",
    };
    const ol: MetadataProviderResult = {
      source: "open_library", externalId: "/works/OL1W", title: "Dune", authors: ["Frank Herbert"],
      isbn13: "9780441013593", publishedYear: null, originalYear: 1965, language: "mr",
    };
    const merged = mergeSameEdition(google, ol);
    expect(merged.publishedYear).toBeNull();
    expect(merged.originalYear).toBe(1965);
    expect(merged.language).toBe("mr");
  });

  it("ranks preferred-language editions above otherwise equivalent ones", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({ items: [] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({
      docs: [
        olDoc({ language: ["fre"], isbn: ["9780441013593"] }),
        olDoc({ key: "/works/OL2W", language: ["mar"], isbn: ["9780441013609"] }),
      ],
    }));
    const result = await searchBookMetadata({ title: "Dune", author: "Frank Herbert" }, { googleFetch, openLibraryFetch });
    expect(result.candidates.map((c) => c.language)).toEqual(["mr", "fr"]);
  });

  it("keeps different ISBNs as separate edition candidates even with identical titles", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({ items: [googleItem()] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [olDoc({ isbn: ["9780441013609"], first_publish_year: 1975 })] }));
    const result = await searchBookMetadata({ title: "Dune", author: "Frank Herbert" }, { googleFetch, openLibraryFetch });
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map((c) => c.isbn13).sort()).toEqual(["9780441013593", "9780441013609"]);
  });

  it("falls back to Open Library when Google is rate-limited", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({}, 429));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [olDoc()] }));
    const result = await searchBookMetadata({ title: "Dune" }, { googleFetch, openLibraryFetch });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].sources).toEqual(["open_library"]);
    expect(result.providers.find((p) => p.source === "google_books")?.ok).toBe(false);
    expect(result.providers.find((p) => p.source === "open_library")?.ok).toBe(true);
  });

  it("preserves Devanagari and Indian-language metadata", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({ items: [] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({
      docs: [olDoc({ title: "पुस्तकं", author_name: ["विश्वनाथ मेळघाटकर"], publisher: ["मौज प्रकाशन"], first_publish_year: 1985, isbn: [] })],
    }));
    const result = await searchBookMetadata({ title: "पुस्तकं" }, { googleFetch, openLibraryFetch });
    expect(result.candidates[0].title).toBe("पुस्तकं");
    expect(result.candidates[0].authors).toEqual(["विश्वनाथ मेळघाटकर"]);
    expect(result.candidates[0].publisher).toBe("मौज प्रकाशन");
    expect(result.candidates[0].originalYear).toBe(1985);
    expect(result.candidates[0].publishedYear).toBeNull();
  });

  it("caches identical queries and avoids repeated provider calls", async () => {
    type SearchResult = Awaited<ReturnType<typeof searchBookMetadata>>;
    const cache = new BoundedCache<SearchResult>(10, 60_000);
    const googleFetch = vi.fn(async () => jsonResponse({ items: [googleItem()] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [] }));
    const opts = { googleFetch, openLibraryFetch, cache };
    await searchBookMetadata({ isbn: "9780441013593" }, opts);
    await searchBookMetadata({ isbn: "0-441-01359-4" }, opts);
    expect(googleFetch).toHaveBeenCalledTimes(1);
    expect(openLibraryFetch).toHaveBeenCalledTimes(1);
  });
});
