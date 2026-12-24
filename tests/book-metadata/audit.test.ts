import { beforeEach, describe, expect, it, vi } from "vitest";
import { BoundedCache } from "@/lib/book-metadata/cache";
import { cooldownRemainingMs, createCircuitBreaker, recordRateLimit } from "@/lib/book-metadata/circuit-breaker";
import { normalizeEditionIsbn } from "@/lib/book-metadata/isbn";
import { defaultGoogleCircuit, searchGoogleBooks } from "@/lib/book-metadata/providers/google-books";
import { searchOpenLibrary } from "@/lib/book-metadata/providers/open-library";
import { defaultCache, searchBookMetadata } from "@/lib/book-metadata/service";
import { titleSimilarity } from "@/lib/book-metadata/normalize";

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  defaultGoogleCircuit.consecutiveRateLimits = 0;
  defaultGoogleCircuit.cooldownUntil = 0;
  defaultGoogleCircuit.trips = 0;
  defaultCache.clear();
});

describe("provider failure isolation", () => {
  it("Google 503 does not prevent Open Library results", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({}, 503));
    const openLibraryFetch = vi.fn(async () => jsonResponse({
      docs: [{ key: "/works/OL2W", title: "Dune", author_name: ["Frank Herbert"], first_publish_year: 1965, isbn: ["9780441013593"] }],
    }));
    const result = await searchBookMetadata({ isbn: "9780441013593" }, { googleFetch, openLibraryFetch });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].sources).toEqual(["open_library"]);
    expect(result.providers.find((p) => p.source === "google_books")?.reason).toBe("error");
  });

  it("Open Library failure does not prevent Google results", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({
      items: [{ id: "g1", volumeInfo: { title: "Dune", authors: ["Frank Herbert"], industryIdentifiers: [{ type: "ISBN_13", identifier: "9780441013593" }] } }],
    }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({}, 500));
    const result = await searchBookMetadata({ isbn: "9780441013593" }, { googleFetch, openLibraryFetch });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].sources).toEqual(["google_books"]);
    expect(result.providers.find((p) => p.source === "open_library")?.reason).toBe("error");
  });

  it("both providers failing returns empty candidates and provider health", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({}, 503));
    const result = await searchBookMetadata({ title: "Dune" }, { fetchImpl });
    expect(result.candidates).toEqual([]);
    expect(result.providers).toHaveLength(2);
    expect(result.providers.every((p) => !p.ok)).toBe(true);
  });

  it("Google timeout does not throw out of the provider", async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
    });
    const outcome = await searchGoogleBooks({ title: "Dune" }, { fetchImpl });
    expect(outcome.status).toBe("timeout");
    expect(outcome.results).toEqual([]);
  });

  it("Open Library timeout does not throw out of the provider", async () => {
    const fetchImpl = vi.fn(async () => {
      throw Object.assign(new Error("timeout"), { name: "AbortError" });
    });
    const outcome = await searchOpenLibrary({ title: "Dune" }, { fetchImpl });
    expect(outcome.status).toBe("timeout");
    expect(outcome.results).toEqual([]);
  });
});

describe("circuit-breaker recovery", () => {
  it("trips after three consecutive 429s and recovers after cooldown", async () => {
    const now = Date.now();
    const circuit = createCircuitBreaker();
    recordRateLimit(circuit, now);
    recordRateLimit(circuit, now);
    recordRateLimit(circuit, now);
    expect(cooldownRemainingMs(circuit, now)).toBe(60_000);

    const fetchImpl = vi.fn(async () => jsonResponse({ items: [] }));
    const blocked = await searchGoogleBooks({ title: "Dune" }, { fetchImpl, circuit });
    expect(blocked.status).toBe("cooldown");
    expect(fetchImpl).not.toHaveBeenCalled();

    // Simulate cooldown elapsed and a successful response.
    circuit.cooldownUntil = 0;
    const recovered = await searchGoogleBooks({ title: "Dune" }, { fetchImpl, circuit });
    expect(recovered.status).toBe("ok");
    expect(circuit.consecutiveRateLimits).toBe(0);
  });

  it("retries 429 once when the next attempt succeeds", async () => {
    const circuit = createCircuitBreaker();
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls++;
      return calls === 1 ? jsonResponse({}, 429) : jsonResponse({ items: [] });
    });
    const outcome = await searchGoogleBooks({ title: "Dune" }, { fetchImpl, circuit, sleep: async () => {} });
    expect(outcome.status).toBe("ok");
    expect(circuit.consecutiveRateLimits).toBe(0);
    expect(calls).toBe(2);
  });
});

describe("Indian ISBN and regional-language metadata", () => {
  it("normalizes Indian ISBN-13 with hyphens and spaces", () => {
    expect(normalizeEditionIsbn("978-81-220-0830-2").isbn13).toBe("9788122008302");
    expect(normalizeEditionIsbn("978-93-5094-567-8")).toEqual({});
  });

  it("scores transliterated and Devanagari titles without discarding either", () => {
    expect(titleSimilarity("रामायणम्", "रामायणम्")).toBe(1);
    expect(titleSimilarity("Ramayana", "रामायणम्")).toBeGreaterThan(0);
    expect(titleSimilarity("Ramayana", "रामायणम्")).toBeLessThan(1);
  });

  it("preserves Marathi, Hindi and Indian publisher metadata", async () => {
    const googleFetch = vi.fn(async () => jsonResponse({ items: [] }));
    const openLibraryFetch = vi.fn(async () => jsonResponse({
      docs: [
        {
          key: "/works/OL10W", title: "पुस्तकं", author_name: ["विश्वनाथ मेळघाटकर"],
          first_publish_year: 1985, publisher: ["मौज प्रकाशन"], subject: ["मराठी साहित्य"], isbn: [],
        },
        {
          key: "/works/OL11W", title: "कितने दिन बाकी है", author_name: ["रवीन्द्रनाथ टागोर"],
          first_publish_year: 1937, publisher: ["साहित्य अकादमी"], subject: ["हिन्दी"], isbn: [],
        },
      ],
    }));
    const result = await searchBookMetadata({ title: "पुस्तकं" }, { googleFetch, openLibraryFetch });
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0].title).toBe("पुस्तकं");
    expect(result.candidates[0].publisher).toBe("मौज प्रकाशन");
    expect(result.candidates[0].subjects).toContain("मराठी साहित्य");
    expect(result.candidates[1].title).toBe("कितने दिन बाकी है");
    expect(result.candidates[1].publisher).toBe("साहित्य अकादमी");
  });
});

describe("credential isolation", () => {
  it("never places the Google API key in candidate or provider output", async () => {
    const apiKey = "SERVER_ONLY_TEST_KEY";
    const googleFetch = vi.fn(async (url: string) => {
      expect(url).toContain(`key=${apiKey}`);
      return jsonResponse({ items: [] });
    });
    const openLibraryFetch = vi.fn(async () => jsonResponse({ docs: [] }));
    const cache = new BoundedCache<Awaited<ReturnType<typeof searchBookMetadata>>>(5, 60_000);
    const result = await searchBookMetadata({ title: "Dune" }, { googleApiKey: apiKey, googleFetch, openLibraryFetch, cache });
    expect(JSON.stringify(result)).not.toContain(apiKey);
  });
});
