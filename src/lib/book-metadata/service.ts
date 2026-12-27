import "server-only";
import { BoundedCache } from "./cache";
import { normalizeEditionIsbn } from "./isbn";
import { compactText, normalizeText } from "./normalize";
import { searchGoogleBooks } from "./providers/google-books";
import { searchOpenLibrary } from "./providers/open-library";
import { compareCandidates, confidenceFor, scoreCandidate } from "./score";
import type {
  CircuitBreaker,
  FetchLike,
  MetadataCandidate,
  MetadataProviderResult,
  MetadataQuery,
  MetadataSearchResult,
  ProviderHealth,
} from "./types";

export type SearchServiceOptions = {
  googleApiKey?: string;
  fetchImpl?: FetchLike;
  googleFetch?: FetchLike;
  openLibraryFetch?: FetchLike;
  googleCircuit?: CircuitBreaker;
  cache?: BoundedCache<MetadataSearchResult>;
};

export const defaultCache = new BoundedCache<MetadataSearchResult>();

export function queryCacheKey(query: MetadataQuery): string {
  return JSON.stringify({
    isbn: normalizeEditionIsbn(query.isbn).key ?? compactText(query.isbn),
    title: compactText(query.title),
    author: compactText(query.author),
    text: compactText(query.text),
  });
}

function editionIdentity(result: MetadataProviderResult): string {
  const isbn = normalizeEditionIsbn(result.isbn13 ?? result.isbn10 ?? result.editionKey).key;
  if (isbn) return `isbn:${isbn}`;
  return `${result.source}:${compactText(result.title)}:${compactText(result.authors[0])}`;
}

function matchesQueryIsbn(result: MetadataProviderResult, wanted: string | null): boolean {
  if (!wanted) return false;
  const found = normalizeEditionIsbn(result.isbn13 ?? result.isbn10 ?? result.editionKey).key;
  return Boolean(found && found === wanted);
}

/**
 * Merges two provider records for the same ISBN-13 edition.
 * Google wins for edition publication year, publisher, description and cover;
 * Open Library's first_publish_year is preserved separately as originalYear.
 * Never replaces the edition's publishedYear with originalYear.
 */
export function mergeSameEdition(google: MetadataProviderResult, openLibrary: MetadataProviderResult): MetadataCandidate {
  const sources = ["google_books", "open_library"] as const;
  const originalYear = openLibrary.originalYear ?? null;
  return {
    ...google,
    sources: [...sources],
    publishedYear: google.publishedYear ?? openLibrary.publishedYear ?? null,
    originalYear,
    isbn13: google.isbn13 ?? openLibrary.isbn13 ?? null,
    isbn10: google.isbn10 ?? openLibrary.isbn10 ?? null,
    authors: google.authors.length ? google.authors : openLibrary.authors,
    subjects: google.subjects?.length ? google.subjects : openLibrary.subjects,
    pages: google.pages ?? openLibrary.pages ?? null,
    coverUrl: google.coverUrl ?? openLibrary.coverUrl ?? null,
    description: google.description ?? openLibrary.description ?? null,
    publisher: google.publisher ?? openLibrary.publisher ?? null,
    language: google.language ?? openLibrary.language ?? null,
    score: 0,
    confidence: "low",
    matchedOn: "isbn",
  };
}

function confidenceForQuery(score: number, query: MetadataQuery, exactIsbnMatch: boolean): MetadataCandidate["confidence"] {
  const confidence = confidenceFor(score, exactIsbnMatch);
  // A title (or free text) without an author is a guess, so it never claims high confidence.
  const titleOnly = Boolean(normalizeText(query.title) || normalizeText(query.text)) && !normalizeText(query.author);
  return titleOnly && confidence === "high" ? "medium" : confidence;
}

function matchedOnFor(query: MetadataQuery, exactIsbnMatch: boolean): MetadataCandidate["matchedOn"] {
  if (exactIsbnMatch) return "isbn";
  if (normalizeText(query.title) || normalizeText(query.text)) return normalizeText(query.author) ? "title-author" : "title";
  return "isbn";
}

function makeCandidate(result: MetadataProviderResult, query: MetadataQuery, wantedIsbn: string | null): MetadataCandidate {
  const exactIsbnMatch = matchesQueryIsbn(result, wantedIsbn);
  const score = scoreCandidate(result, query, exactIsbnMatch);
  return {
    ...result,
    sources: [result.source],
    score,
    confidence: confidenceForQuery(score, query, exactIsbnMatch),
    matchedOn: matchedOnFor(query, exactIsbnMatch),
  };
}

/** Queries both providers concurrently, then merges only same-ISBN editions. */
export async function searchBookMetadata(query: MetadataQuery, options: SearchServiceOptions = {}): Promise<MetadataSearchResult> {
  if (!normalizeEditionIsbn(query.isbn).key && !normalizeText(query.title) && !normalizeText(query.text)) {
    return { query, candidates: [], providers: [] };
  }
  const cache = options.cache ?? defaultCache;
  const key = queryCacheKey(query);
  const cached = cache.get(key);
  if (cached) return { ...cached, query };

  const [googleOutcome, olOutcome] = await Promise.all([
    searchGoogleBooks(query, {
      apiKey: options.googleApiKey ?? process.env.GOOGLE_BOOKS_API_KEY,
      fetchImpl: options.googleFetch ?? options.fetchImpl,
      circuit: options.googleCircuit,
    }),
    searchOpenLibrary(query, {
      fetchImpl: options.openLibraryFetch ?? options.fetchImpl,
    }),
  ]);

  const providers: ProviderHealth[] = [
    { source: "google_books", ok: googleOutcome.status === "ok", reason: googleOutcome.status === "ok" ? undefined : googleOutcome.status },
    { source: "open_library", ok: olOutcome.status === "ok", reason: olOutcome.status === "ok" ? undefined : olOutcome.status },
  ];

  const wantedIsbn = normalizeEditionIsbn(query.isbn).key ?? null;
  const byIdentity = new Map<string, MetadataCandidate>();
  const googleByIsbn = new Map<string, MetadataProviderResult>();

  for (const result of googleOutcome.results) {
    const id = editionIdentity(result);
    const googleIsbn13 = normalizeEditionIsbn(result.isbn13).isbn13;
    if (googleIsbn13) googleByIsbn.set(googleIsbn13, result);
    const candidate = makeCandidate(result, query, wantedIsbn);
    const existing = byIdentity.get(id);
    if (!existing || candidate.score > existing.score) byIdentity.set(id, candidate);
  }

  for (const result of olOutcome.results) {
    const isbn13 = normalizeEditionIsbn(result.isbn13).isbn13;
    const googleMatch = isbn13 ? googleByIsbn.get(isbn13) : undefined;
    if (googleMatch) {
      const merged = mergeSameEdition(googleMatch, result);
      const exactIsbnMatch = matchesQueryIsbn(merged, wantedIsbn);
      merged.score = scoreCandidate(merged, query, exactIsbnMatch);
      merged.confidence = confidenceForQuery(merged.score, query, exactIsbnMatch);
      merged.matchedOn = matchedOnFor(query, exactIsbnMatch);
      byIdentity.set(`isbn:${isbn13}`, merged);
      continue;
    }
    const id = editionIdentity(result);
    const candidate = makeCandidate(result, query, wantedIsbn);
    const existing = byIdentity.get(id);
    if (!existing) {
      byIdentity.set(id, candidate);
    } else if (!existing.sources.includes("google_books") && candidate.score > existing.score) {
      byIdentity.set(id, candidate);
    }
  }

  const candidates = [...byIdentity.values()].sort(compareCandidates);
  const result: MetadataSearchResult = { query, candidates, providers };
  // Never cache a degraded or total provider outage; let the next request retry.
  if (providers.every((p) => p.ok)) cache.set(key, result);
  return result;
}
