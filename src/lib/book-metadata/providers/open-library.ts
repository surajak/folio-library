import { normalizeLanguage } from "../../language-map";
import { normalizeEditionIsbn } from "../isbn";
import { extractYear, normalizeSubjects, normalizeText } from "../normalize";
import { PROVIDER_TIMEOUT_MS, type FetchLike, type MetadataProviderResult, type MetadataQuery } from "../types";

const SEARCH_URL = "https://openlibrary.org/search.json";
const USER_AGENT = "Folio-MiniLibrary/1.0 (book metadata enrichment)";

export type OpenLibraryProviderOptions = {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
};

export type OpenLibrarySearchOutcome = {
  results: MetadataProviderResult[];
  status: "ok" | "timeout" | "error" | "empty";
};

/** Open Library returns MARC-style codes like ["eng", "mar"]; normalise the first known one. */
function primaryLanguage(raw: unknown): string | null {
  const values = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : typeof raw === "string" ? [raw] : [];
  let fallback: string | null = null;
  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed) continue;
    const normalized = normalizeLanguage(trimmed);
    if (normalized) return normalized;
    fallback ??= trimmed;
  }
  return fallback;
}

export function mapOpenLibraryDoc(doc: Record<string, unknown>, requestedIsbn?: string | null): MetadataProviderResult | null {
  const title = typeof doc.title === "string" ? doc.title.trim() : "";
  if (!title) return null;
  const isbnList = Array.isArray(doc.isbn) ? doc.isbn.filter((i): i is string => typeof i === "string") : [];
  // Open Library search returns a work with all edition ISBNs. If the librarian asked for a
  // specific ISBN, prefer it over the first valid ISBN in the list, no matter its index.
  const wanted = normalizeEditionIsbn(requestedIsbn).key ?? null;
  const wantedMatch = wanted ? isbnList.find((i) => normalizeEditionIsbn(i).key === wanted) : undefined;
  const chosen = wantedMatch ?? isbnList.find((i) => normalizeEditionIsbn(i).isbn13 || normalizeEditionIsbn(i).isbn10);
  const normalized = normalizeEditionIsbn(chosen);
  const isbn13 = normalized.isbn13 ?? null;
  const isbn10 = normalized.isbn10 ?? null;
  const coverId = doc.cover_i;
  const workKey = typeof doc.key === "string" ? doc.key : "";
  return {
    source: "open_library",
    externalId: workKey || title,
    title,
    authors: Array.isArray(doc.author_name) ? doc.author_name.filter((a): a is string => typeof a === "string") : [],
    isbn13,
    isbn10,
    // Open Library search gives first_publish_year for the work, not this edition's year.
    publishedYear: null,
    originalYear: extractYear(doc.first_publish_year as number | undefined),
    publisher: typeof doc.publisher === "string" ? doc.publisher : Array.isArray(doc.publisher) && typeof doc.publisher[0] === "string" ? doc.publisher[0] : null,
    pages: typeof doc.number_of_pages_median === "number" ? doc.number_of_pages_median : null,
    language: primaryLanguage(doc.language),
    description: null,
    subjects: normalizeSubjects(doc.subject as string[] | undefined),
    coverUrl: typeof coverId === "number" ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg` : null,
    editionKey: isbn13 ?? isbn10 ?? null,
  };
}

export async function searchOpenLibrary(query: MetadataQuery, options: OpenLibraryProviderOptions = {}): Promise<OpenLibrarySearchOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS;
  const url = new URL(SEARCH_URL);
  url.searchParams.set("limit", "10");
  url.searchParams.set("fields", "key,title,author_name,first_publish_year,cover_i,isbn,publisher,number_of_pages_median,subject,language");

  const isbn = normalizeEditionIsbn(query.isbn).key;
  const text = normalizeText(query.text);
  if (isbn) url.searchParams.set("isbn", isbn);
  else if (normalizeText(query.title) && normalizeText(query.author)) {
    url.searchParams.set("title", query.title!.trim());
    url.searchParams.set("author", query.author!.trim());
  } else if (normalizeText(query.title)) {
    url.searchParams.set("title", query.title!.trim());
  } else if (text) url.searchParams.set("q", text);
  else return { results: [], status: "empty" };

  try {
    const res = await fetchImpl(url.toString(), { headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { results: [], status: "error" };
    const data = (await res.json()) as { docs?: unknown[] };
    const results = (data.docs ?? [])
      .map((doc) => mapOpenLibraryDoc(doc as Record<string, unknown>, isbn))
      .filter((r): r is MetadataProviderResult => r !== null);
    return { results, status: "ok" };
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return { results: [], status: isTimeout ? "timeout" : "error" };
  }
}
