"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { AlertCircle, Check, ChevronDown, ChevronUp, Loader2, ScanBarcode, Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { BookCover } from "@/components/book-cover";
import { BarcodeScannerDialog } from "@/components/barcode-scanner";
import { useI18n } from "@/i18n/client";
import { languageName } from "@/lib/language-map";
import { normalizeEditionIsbn } from "@/lib/book-metadata/isbn";
import type { MetadataCandidate, MetadataQuery, MetadataSearchResult, MetadataSource, ProviderHealth } from "@/lib/book-metadata/types";

type Props = {
  onSelect: (candidate: MetadataCandidate) => void;
  selectedId?: string | null;
};

const VISIBLE_RESULTS = 5;

export type MetadataSearchMode = { kind: "isbn"; isbn: string } | { kind: "title"; title: string };

const ISBN_PREFIX = /^isbn(?:-?1[03])?\s*[:#-]?\s*/i;
const ISBN_LIKE = /^(?:97[89]\d{10}|\d{9}[\dXx])$/;
const compactIsbnInput = (raw: string) => raw.trim().replace(ISBN_PREFIX, "").replace(/[\s-]/g, "");

/** True when the input is a complete ISBN (10 or 13 digits) even if its check digit is wrong. */
export function looksLikeIsbn(raw: string): boolean {
  return ISBN_LIKE.test(compactIsbnInput(raw));
}

export function detectMetadataSearchMode(raw: string): MetadataSearchMode | null {
  const trimmed = raw.trim().replace(ISBN_PREFIX, "").trim();
  if (!trimmed) return null;
  const compact = trimmed.replace(/[\s-]/g, "");
  if (ISBN_LIKE.test(compact)) {
    const key = normalizeEditionIsbn(compact).key;
    if (key) return { kind: "isbn", isbn: key };
  }
  return { kind: "title", title: trimmed };
}

export function buildMetadataSearchQuery(raw: string, author?: string): MetadataQuery | null {
  const mode = detectMetadataSearchMode(raw);
  if (!mode) return null;
  if (mode.kind === "isbn") return { isbn: mode.isbn };
  const trimmedAuthor = author?.trim();
  if (trimmedAuthor) return { title: mode.title, author: trimmedAuthor };
  // Without a separate author field, several words ("dune frank herbert") search title and author together.
  return /\s/.test(mode.title) ? { text: mode.title } : { title: mode.title };
}

/** Only auto-apply an ISBN search when there is exactly one unambiguous exact match. */
export function pickAutoSelectCandidate(candidates: MetadataCandidate[]): MetadataCandidate | null {
  const exact = candidates.filter((c) => c.confidence === "exact-isbn");
  return exact.length === 1 ? exact[0] : null;
}

export function candidateId(c: MetadataCandidate): string {
  return `${c.isbn13 ?? c.isbn10 ?? ""}:${c.source}:${c.externalId}:${c.title}`;
}

const sourceLabel = (source: MetadataSource) => (source === "google_books" ? "Google Books" : "Open Library");

function ConfidenceBadge({ confidence }: { confidence: MetadataCandidate["confidence"] }) {
  const { t } = useI18n();
  if (confidence === "exact-isbn") {
    return (
      <Badge variant="outline" className="border-emerald-200 bg-emerald-500/10 text-emerald-700">
        {t("bookForm.exactIsbn")}
      </Badge>
    );
  }
  const labels = {
    high: t("bookForm.confidenceHigh"),
    medium: t("bookForm.confidenceMedium"),
    low: t("bookForm.confidenceLow"),
  };
  const variants = {
    high: "border-emerald-200 bg-emerald-500/10 text-emerald-700",
    medium: "border-amber-200 bg-amber-500/10 text-amber-700",
    low: "border-rose-200 bg-rose-500/10 text-rose-700",
  };
  return (
    <Badge variant="outline" className={variants[confidence]}>
      {labels[confidence]}
    </Badge>
  );
}

function ProviderStatus({ providers }: { providers: ProviderHealth[] }) {
  const { t } = useI18n();
  if (!providers.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" aria-label={t("bookForm.providerStatus")}>
      <span>{t("bookForm.providerStatus")}:</span>
      {providers.map((p) => (
        <Badge key={p.source} variant={p.ok ? "secondary" : "outline"} className={p.ok ? "bg-success/12 text-success" : "border-destructive/40 text-destructive"}>
          {sourceLabel(p.source)}: {p.ok ? t("bookForm.providerOk") : t("bookForm.providerDown", { reason: p.reason ?? "error" })}
        </Badge>
      ))}
    </div>
  );
}

function CandidateDetails({ candidate }: { candidate: MetadataCandidate }) {
  const { t } = useI18n();
  const language = candidate.language ? languageName(candidate.language) : null;
  const hasDetails = Boolean(
    candidate.isbn13 || candidate.isbn10 || candidate.originalYear || candidate.pages || language || candidate.subjects?.length,
  );
  if (!hasDetails) return null;

  return (
    <details className="text-xs text-muted-foreground">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium text-foreground/80 hover:text-foreground [&::-webkit-details-marker]:hidden">
        <ChevronDown className="size-3.5" /> {t("bookForm.details")}
      </summary>
      <div className="mt-2 grid grid-cols-1 gap-x-5 gap-y-1 sm:grid-cols-2">
        {candidate.isbn13 && (
          <p>
            <span className="font-medium text-foreground">ISBN-13:</span> <span className="font-mono">{candidate.isbn13}</span>
          </p>
        )}
        {candidate.isbn10 && (
          <p>
            <span className="font-medium text-foreground">ISBN-10:</span> <span className="font-mono">{candidate.isbn10}</span>
          </p>
        )}
        {candidate.originalYear && <p>{t("bookForm.originalYear", { year: candidate.originalYear })}</p>}
        {candidate.pages && (
          <p>
            <span className="font-medium text-foreground">{t("bookFields.pages")}:</span> {candidate.pages}
          </p>
        )}
        {language && (
          <p>
            <span className="font-medium text-foreground">{t("bookFields.language")}:</span> {language}
          </p>
        )}
        {candidate.subjects && candidate.subjects.length > 0 && (
          <p className="sm:col-span-2">
            <span className="font-medium text-foreground">Subjects:</span> {candidate.subjects.slice(0, 6).join(", ")}
          </p>
        )}
      </div>
    </details>
  );
}

function CandidateCard({
  candidate,
  featured,
  selected,
  onSelect,
}: {
  candidate: MetadataCandidate;
  featured?: boolean;
  selected: boolean;
  onSelect: (candidate: MetadataCandidate) => void;
}) {
  const { t } = useI18n();
  const sources = candidate.sources.length > 1 ? t("bookForm.bothSources") : sourceLabel(candidate.sources[0] ?? candidate.source);
  const meta = [candidate.publishedYear ? t("bookForm.editionYear", { year: candidate.publishedYear }) : null, candidate.publisher]
    .filter(Boolean)
    .join(" · ");
  const isbn = candidate.isbn13 ?? candidate.isbn10;
  const language = candidate.language ? languageName(candidate.language) : null;

  return (
    <li
      className={`flex gap-3 rounded-lg border bg-card shadow-sm transition-colors sm:gap-4 ${
        featured ? "border-primary/30 p-4" : "border-muted p-3"
      } ${selected ? "border-primary/50 bg-accent/30 ring-1 ring-primary/20" : ""}`}
    >
      <div className={`shrink-0 overflow-hidden rounded-md ${featured ? "w-24 sm:w-28" : "w-14 sm:w-16"}`}>
        <BookCover title={candidate.title} author={candidate.authors.join(", ")} coverUrl={candidate.coverUrl} size="sm" className="size-full" />
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className={`font-medium leading-snug ${featured ? "text-base" : "text-sm sm:text-base"}`}>{candidate.title}</h3>
              {featured && <Badge className="border-primary/20 bg-primary/10 text-primary">{t("bookForm.bestMatch")}</Badge>}
              <ConfidenceBadge confidence={candidate.confidence} />
              {language && (
                <Badge variant="outline" className="font-normal text-muted-foreground">
                  {language}
                </Badge>
              )}
            </div>
            {candidate.subtitle && <p className="text-xs text-muted-foreground sm:text-sm">{candidate.subtitle}</p>}
            {candidate.authors.length > 0 && <p className="text-sm text-foreground">{candidate.authors.join(", ")}</p>}
          </div>
          {!featured && (
            <Button
              type="button"
              size="sm"
              variant={selected ? "secondary" : "outline"}
              className={selected ? "border-accent bg-accent text-accent-foreground" : ""}
              onClick={() => onSelect(candidate)}
            >
              {selected && <Check className="size-3.5" />}
              {selected ? t("bookForm.selectedEdition") : t("bookForm.selectEdition")}
            </Button>
          )}
        </div>
        {(meta || isbn) && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {meta && <span>{meta}</span>}
            {meta && isbn && <span aria-hidden>·</span>}
            {isbn && <span className="font-mono">{isbn}</span>}
          </p>
        )}
        <CandidateDetails candidate={candidate} />
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <p className="text-xs text-muted-foreground">{sources}</p>
          {featured && (
            <Button
              type="button"
              size="sm"
              variant={selected ? "secondary" : "default"}
              className={selected ? "border-accent bg-accent text-accent-foreground" : ""}
              onClick={() => onSelect(candidate)}
            >
              {selected && <Check className="size-3.5" />}
              {selected ? t("bookForm.selectedEdition") : t("bookForm.selectEdition")}
            </Button>
          )}
        </div>
      </div>
    </li>
  );
}

function SelectedSummary({
  candidate,
  canChange,
  onChange,
}: {
  candidate: MetadataCandidate;
  canChange: boolean;
  onChange: () => void;
}) {
  const { t } = useI18n();
  const sources = candidate.sources.length > 1 ? t("bookForm.bothSources") : sourceLabel(candidate.sources[0] ?? candidate.source);
  const meta = [candidate.authors.join(", "), candidate.publishedYear, sources].filter(Boolean).join(" · ");
  return (
    <div className="flex items-center gap-3 rounded-lg border border-primary/25 bg-accent/30 p-3" role="status">
      <div className="w-10 shrink-0 overflow-hidden rounded">
        <BookCover title={candidate.title} author={candidate.authors.join(", ")} coverUrl={candidate.coverUrl} size="sm" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium text-primary">{t("bookForm.selectedEdition")}</p>
        <p className="truncate text-sm font-medium">{candidate.title}</p>
        <p className="truncate text-xs text-muted-foreground">{meta}</p>
      </div>
      {canChange && (
        <Button type="button" size="sm" variant="outline" onClick={onChange}>
          {t("bookForm.changeEdition")}
        </Button>
      )}
    </div>
  );
}

function SearchSkeleton() {
  const { t } = useI18n();
  return (
    <div className="space-y-3" role="status" aria-live="polite">
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" /> {t("bookForm.searching")}
      </p>
      {[0, 1].map((i) => (
        <div key={i} className="flex gap-4 rounded-lg border border-muted bg-card p-4">
          <Skeleton className="aspect-[2/3] w-20 shrink-0" />
          <div className="flex-1 space-y-2 py-1">
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-3 w-1/2" />
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="h-7 w-28" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Single smart search (ISBN/barcode or title) backed by POST /api/books/metadata-search. */
export function MetadataSearch({ onSelect, selectedId }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [author, setAuthor] = useState("");
  const [showAuthor, setShowAuthor] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MetadataSearchResult | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [showResults, setShowResults] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const mode = useMemo(() => detectMetadataSearchMode(query), [query]);
  const selected = useMemo(
    () => result?.candidates.find((c) => candidateId(c) === selectedId) ?? null,
    [result, selectedId],
  );

  const runSearch = useCallback(
    async (overrideQuery?: string) => {
      const rawQuery = (overrideQuery ?? query).trim();
      if (detectMetadataSearchMode(rawQuery)?.kind === "title" && looksLikeIsbn(rawQuery)) {
        setError(t("bookForm.searchInvalidIsbn"));
        return;
      }
      const body = buildMetadataSearchQuery(rawQuery, author);
      if (!body) {
        setError(t("bookForm.searchNeedInput"));
        return;
      }

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      setError(null);
      setShowAll(false);
      setShowResults(true);

      try {
        const res = await fetch("/api/books/metadata-search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (res.status === 403) {
          setError(t("bookForm.searchForbidden"));
          setResult(null);
          return;
        }
        if (!res.ok) {
          setError(t("bookForm.searchFailed"));
          setResult(null);
          return;
        }
        const data = (await res.json()) as MetadataSearchResult;
        if (controller.signal.aborted) return;
        setResult(data);

        if (body.isbn) {
          const auto = pickAutoSelectCandidate(data.candidates);
          if (auto) {
            onSelect(auto);
            setShowResults(false);
          }
        }
      } catch {
        if (controller.signal.aborted) return;
        setError(t("bookForm.searchFailed"));
        setResult(null);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    },
    [author, onSelect, query, t],
  );

  const handleSelect = (candidate: MetadataCandidate) => {
    onSelect(candidate);
    setShowResults(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void runSearch();
    }
  };

  const clearSearch = () => {
    setQuery("");
    setError(null);
  };

  const candidates = result?.candidates ?? [];
  const visibleCandidates = showAll ? candidates : candidates.slice(0, VISIBLE_RESULTS);
  const topCandidate = visibleCandidates[0];
  const restCandidates = visibleCandidates.slice(1);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Search className="size-4 text-primary" /> {t("bookForm.searchTitle")}
          </CardTitle>
          <CardDescription>{t("bookForm.searchDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <Field label={t("bookForm.searchSmartLabel")}>
              <div
                className={`flex items-center gap-2 rounded-lg border bg-card pl-3 transition-shadow focus-within:ring-3 focus-within:ring-ring/30 ${
                  loading ? "opacity-60" : ""
                }`}
              >
                <Search className="size-4 shrink-0 text-muted-foreground" />
                <Input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleKeyDown}
                  placeholder={t("bookForm.searchSmartPlaceholder")}
                  className="h-10 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
                  disabled={loading}
                  aria-label={t("bookForm.searchSmartLabel")}
                  autoComplete="off"
                />
                {query && !loading && (
                  <button
                    type="button"
                    aria-label={t("catalogue.clear")}
                    className="text-muted-foreground hover:text-foreground"
                    onClick={clearSearch}
                  >
                    <X className="size-4" />
                  </button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="mr-1"
                  aria-label={t("bookForm.scan")}
                  title={t("bookForm.scan")}
                  onClick={() => setScanOpen(true)}
                  disabled={loading}
                >
                  <ScanBarcode />
                </Button>
              </div>
            </Field>
            <Button type="button" className="h-10 min-w-[150px]" onClick={() => void runSearch()} disabled={loading} aria-busy={loading}>
              {loading ? <Loader2 className="animate-spin" /> : <Search />} {loading ? t("bookForm.searching") : t("bookForm.search")}
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <button
              type="button"
              className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground"
              onClick={() => setShowAuthor((v) => !v)}
              aria-expanded={showAuthor}
              aria-controls="metadata-search-author"
            >
              <ChevronDown className={`size-3.5 transition-transform ${showAuthor ? "rotate-180" : ""}`} />
              {showAuthor ? t("bookForm.hideAuthor") : t("bookForm.addAuthor")}
            </button>
            {mode?.kind === "isbn" && (
              <Badge variant="secondary" className="font-mono text-[0.7rem] font-normal">
                {t("bookForm.searchIsbnDetected")} · {mode.isbn}
              </Badge>
            )}
          </div>

          {showAuthor && (
            <Field label={t("bookForm.searchAuthor")}>
              <Input
                id="metadata-search-author"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                onKeyDown={handleKeyDown}
                disabled={loading}
                className="sm:max-w-sm"
                aria-label={t("bookForm.searchAuthor")}
                autoComplete="off"
              />
            </Field>
          )}

          {error && (
            <div className="flex items-center gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertCircle className="size-4 shrink-0" />
              <div>{error}</div>
              <Button type="button" size="sm" onClick={() => void runSearch()} disabled={loading}>
                {t("bookForm.retry")}
              </Button>
            </div>
          )}

          {loading ? (
            <SearchSkeleton />
          ) : result ? (
            selected && !showResults ? (
              <SelectedSummary candidate={selected} canChange={candidates.length > 1} onChange={() => setShowResults(true)} />
            ) : (
              <div className="space-y-3" aria-live="polite">
                <ProviderStatus providers={result.providers} />
                {candidates.length === 0 ? (
                  <p className="rounded-lg border border-dashed bg-muted/30 p-4 text-sm text-muted-foreground">{t("bookForm.noResults")}</p>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-sm font-semibold text-foreground">{t("bookForm.resultsFound", { count: candidates.length })}</h2>
                      {candidates.length > VISIBLE_RESULTS && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setShowAll((v) => !v)}
                          aria-expanded={showAll}
                        >
                          {showAll ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
                          {showAll ? t("bookForm.showFewerResults") : t("bookForm.showAllResults", { count: candidates.length })}
                        </Button>
                      )}
                    </div>
                    <ul className="space-y-2.5">
                      {topCandidate && (
                        <CandidateCard
                          candidate={topCandidate}
                          featured
                          selected={candidateId(topCandidate) === selectedId}
                          onSelect={handleSelect}
                        />
                      )}
                      {restCandidates.map((c) => (
                        <CandidateCard
                          key={candidateId(c)}
                          candidate={c}
                          selected={candidateId(c) === selectedId}
                          onSelect={handleSelect}
                        />
                      ))}
                    </ul>
                    {candidates.length > VISIBLE_RESULTS && showAll && (
                      <div className="flex justify-center">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setShowAll(false)}>
                          <ChevronUp className="size-3.5" /> {t("bookForm.showFewerResults")}
                        </Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )
          ) : null}
        </CardContent>
      </Card>

      <BarcodeScannerDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        onDetected={(isbn) => {
          setScanOpen(false);
          setQuery(isbn);
          setAuthor("");
          void runSearch(isbn);
        }}
      />
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}
