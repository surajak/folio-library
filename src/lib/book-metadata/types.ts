export type MetadataSource = "google_books" | "open_library";

export type MetadataQuery = {
  isbn?: string | null;
  title?: string | null;
  author?: string | null;
  /** Free-form "title author" text when the author wasn't entered in its own field. */
  text?: string | null;
};

export type MetadataProviderResult = {
  source: MetadataSource;
  externalId: string;
  title: string;
  subtitle?: string | null;
  authors: string[];
  isbn10?: string | null;
  isbn13?: string | null;
  /** Publication year for this specific edition. */
  publishedYear?: number | null;
  /** Open Library first_publish_year: original work, not this edition. */
  originalYear?: number | null;
  publisher?: string | null;
  pages?: number | null;
  language?: string | null;
  description?: string | null;
  subjects?: string[];
  coverUrl?: string | null;
  /** Stable key for dedupe and testing; never exposed to browsers. */
  editionKey?: string | null;
};

export type MetadataCandidate = MetadataProviderResult & {
  sources: MetadataSource[];
  score: number;
  confidence: "exact-isbn" | "high" | "medium" | "low";
  /** Provider names that supplied this edition. */
  matchedOn: "isbn" | "title-author" | "title";
};

export type ProviderHealth = {
  source: MetadataSource;
  ok: boolean;
  reason?: "timeout" | "rate-limited" | "error" | "cooldown" | "empty";
};

export type CircuitBreaker = {
  consecutiveRateLimits: number;
  cooldownUntil: number;
  trips: number;
};

export type MetadataSearchResult = {
  query: MetadataQuery;
  candidates: MetadataCandidate[];
  providers: ProviderHealth[];
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Shared timeout for provider requests, in milliseconds. */
export const PROVIDER_TIMEOUT_MS = 8000;

/** Bounded retries only for safe idempotent GET responses. */
export const GOOGLE_MAX_ATTEMPTS = 3;
export const GOOGLE_CB_THRESHOLD = 3;
export const GOOGLE_CB_COOLDOWN_MS = 60_000;
