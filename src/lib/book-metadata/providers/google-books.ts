import "server-only";
import { normalizeEditionIsbn } from "../isbn";
import { extractYear, normalizeSubjects, normalizeText } from "../normalize";
import { createCircuitBreaker, isCoolingDown, recordRateLimit, recordSuccess, type CircuitBreaker } from "../circuit-breaker";
import {
  GOOGLE_MAX_ATTEMPTS,
  PROVIDER_TIMEOUT_MS,
  type FetchLike,
  type MetadataProviderResult,
  type MetadataQuery,
} from "../types";

const GOOGLE_BOOKS_URL = "https://www.googleapis.com/books/v1/volumes";
const USER_AGENT = "Folio-MiniLibrary/1.0 (book metadata enrichment)";

export type GoogleProviderOptions = {
  apiKey?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  circuit?: CircuitBreaker;
  /** Injectable sleep for deterministic retry tests; defaults to no delay in serverless. */
  sleep?: (ms: number) => Promise<void>;
};

export type GoogleSearchOutcome = {
  results: MetadataProviderResult[];
  status: "ok" | "rate-limited" | "cooldown" | "timeout" | "error" | "empty";
};

export function googleBooksQuery(query: MetadataQuery): string {
  const isbn = normalizeEditionIsbn(query.isbn).key;
  // ISBN alone identifies one edition. Adding title/author filters over-filters valid ISBN lookups.
  if (isbn) return `isbn:${isbn}`;
  const parts: string[] = [];
  if (normalizeText(query.title)) parts.push(`intitle:${query.title!.trim()}`);
  if (normalizeText(query.author)) parts.push(`inauthor:${query.author!.trim()}`);
  if (parts.length) return parts.join("+");
  // Free text searches every field, so "dune frank herbert" finds the right edition.
  // normalizeText also strips search operators such as "-" so typed punctuation stays literal.
  return normalizeText(query.text);
}

/** Prefers the largest Google Books cover and always upgrades http to https with zoom=1. */
export function googleCoverUrl(imageLinks: Record<string, unknown> | undefined): string | null {
  if (!imageLinks) return null;
  for (const size of ["extraLarge", "large", "medium", "thumbnail", "smallThumbnail"]) {
    const raw = imageLinks[size];
    if (typeof raw !== "string" || !raw.startsWith("http")) continue;
    // zoom=0 makes Google serve its "image not available" placeholder; zoom=1 is the standard cover.
    return raw.replace(/^http:\/\//, "https://").replace(/zoom=\d+/, "zoom=1");
  }
  return null;
}

export function mapGoogleItem(item: Record<string, unknown>): MetadataProviderResult | null {
  const info = (item.volumeInfo ?? {}) as Record<string, unknown>;
  const title = typeof info.title === "string" ? info.title.trim() : "";
  if (!title) return null;
  const identifiers = Array.isArray(info.industryIdentifiers) ? info.industryIdentifiers : [];
  const byType = new Map<string, string>();
  for (const ident of identifiers) {
    if (ident && typeof ident === "object" && "type" in ident && "identifier" in ident) {
      const { type, identifier } = ident as { type?: unknown; identifier?: unknown };
      if (typeof type === "string" && typeof identifier === "string") byType.set(type, identifier);
    }
  }
  const authors = Array.isArray(info.authors) ? info.authors.filter((a): a is string => typeof a === "string" && Boolean(a.trim())) : [];
  const images = (info.imageLinks ?? {}) as Record<string, unknown>;
  return {
    source: "google_books",
    externalId: typeof item.id === "string" ? item.id : title,
    title,
    subtitle: typeof info.subtitle === "string" ? info.subtitle : null,
    authors,
    isbn13: normalizeEditionIsbn(byType.get("ISBN_13")).isbn13 ?? null,
    isbn10: normalizeEditionIsbn(byType.get("ISBN_10")).isbn10 ?? null,
    publishedYear: extractYear(info.publishedDate as string | undefined),
    publisher: typeof info.publisher === "string" ? info.publisher : null,
    pages: typeof info.pageCount === "number" ? info.pageCount : null,
    language: typeof info.language === "string" ? info.language : null,
    description: typeof info.description === "string" ? info.description : null,
    subjects: normalizeSubjects(info.categories as string[] | undefined),
    coverUrl: googleCoverUrl(images),
    editionKey: normalizeEditionIsbn(byType.get("ISBN_13") ?? byType.get("ISBN_10")).key ?? null,
  };
}

export const defaultGoogleCircuit = createCircuitBreaker();

export async function searchGoogleBooks(query: MetadataQuery, options: GoogleProviderOptions = {}): Promise<GoogleSearchOutcome> {
  const circuit = options.circuit ?? defaultGoogleCircuit;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const sleep = options.sleep ?? (async () => {});

  if (isCoolingDown(circuit)) return { results: [], status: "cooldown" };
  const q = googleBooksQuery(query);
  if (!q) return { results: [], status: "empty" };

  const url = new URL(GOOGLE_BOOKS_URL);
  url.searchParams.set("q", q);
  url.searchParams.set("maxResults", "10");
  url.searchParams.set("printType", "books");
  if (options.apiKey) url.searchParams.set("key", options.apiKey);

  for (let attempt = 0; attempt < GOOGLE_MAX_ATTEMPTS; attempt++) {
    try {
      const res = await fetchImpl(url.toString(), { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 429) {
        recordRateLimit(circuit);
        if (isCoolingDown(circuit)) return { results: [], status: "rate-limited" };
        if (attempt < GOOGLE_MAX_ATTEMPTS - 1) await sleep(2 ** attempt * 1000);
        continue;
      }
      if (!res.ok) return { results: [], status: "error" };
      const data = (await res.json()) as { items?: unknown[] };
      recordSuccess(circuit);
      const results = (data.items ?? [])
        .map((item) => mapGoogleItem(item as Record<string, unknown>))
        .filter((r): r is MetadataProviderResult => r !== null);
      return { results, status: "ok" };
    } catch (err) {
      const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      if (isTimeout) return { results: [], status: "timeout" };
      return { results: [], status: "error" };
    }
  }
  return { results: [], status: "rate-limited" };
}
