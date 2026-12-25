"use client";

import { useCallback, useState } from "react";
import { AlertCircle, Check, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BookCover } from "@/components/book-cover";
import { useI18n } from "@/i18n/client";
import { languageName } from "@/lib/language-map";
import type { MetadataCandidate, MetadataSource, MetadataSearchResult, ProviderHealth } from "@/lib/book-metadata/types";

type Props = {
  onSelect: (candidate: MetadataCandidate) => void;
  selectedId?: string | null;
};

const sourceLabel = (source: MetadataSource) => (source === "google_books" ? "Google Books" : "Open Library");

type SearchCriterion = "isbn" | "title" | "author" | "none";

function candidateId(c: MetadataCandidate): string {
  return `${c.isbn13 ?? c.isbn10 ?? ""}:${c.source}:${c.externalId}:${c.title}`;
}

function Row({ label, value }: { label: string; value?: string | number | null }) {
  if (value === undefined || value === null || value === "") return null;
  return (
    <p className="text-xs text-muted-foreground">
      <span className="font-medium text-foreground">{label}:</span> {value}
    </p>
  );
}

function ConfidenceBadge({ confidence }: { confidence: MetadataCandidate["confidence"] }) {
  const variants: Record<string, string> = {
    "exact-isbn": "bg-emerald-500/10 text-emerald-700 border-emerald-200",
    high: "bg-emerald-500/10 text-emerald-700 border-emerald-200",
    medium: "bg-amber-500/10 text-amber-700 border-amber-200",
    low: "bg-rose-500/10 text-rose-700 border-rose-200",
  };
  const labels: Record<string, string> = {
    "exact-isbn": "Exact",
    high: "High",
    medium: "Medium",
    low: "Low",
  };
  return (
    <Badge variant="outline" className={variants[confidence] ?? "bg-muted text-muted-foreground"}>
      {labels[confidence] ?? confidence}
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

/** Ranked metadata picker backed by POST /api/books/metadata-search. Selecting fills the editable form only. */
export function MetadataSearch({ onSelect, selectedId }: Props) {
  const { t } = useI18n();
  const [isbn, setIsbn] = useState("");
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [criterion, setCriterion] = useState<SearchCriterion>("none");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MetadataSearchResult | null>(null);

  const clearOtherFields = useCallback((keep: SearchCriterion) => {
    if (keep !== "isbn") setIsbn("");
    if (keep !== "title") setTitle("");
    if (keep !== "author") setAuthor("");
  }, []);

  const search = useCallback(
    async (e?: React.FormEvent | React.MouseEvent | React.KeyboardEvent) => {
      e?.preventDefault();
      e?.stopPropagation();
      if (loading) return;
      if (!isbn.trim() && !title.trim() && !author.trim()) {
        setError(t("bookForm.searchNeedInput"));
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const res = await fetch("/api/books/metadata-search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            isbn: criterion === "isbn" ? isbn.trim() || undefined : undefined,
            title: criterion === "title" ? title.trim() || undefined : undefined,
            author: criterion === "author" ? author.trim() || undefined : undefined,
          }),
        });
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
        setResult((await res.json()) as MetadataSearchResult);
      } catch {
        setError(t("bookForm.searchFailed"));
        setResult(null);
      } finally {
        setLoading(false);
      }
    },
    [isbn, title, author, criterion, loading, t]
  );

  const handleIsbnChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setIsbn(e.target.value);
      setCriterion("isbn");
      clearOtherFields("isbn");
    },
    [clearOtherFields]
  );

  const handleTitleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setTitle(e.target.value);
      setCriterion("title");
      clearOtherFields("title");
    },
    [clearOtherFields]
  );

  const handleAuthorChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setAuthor(e.target.value);
      setCriterion("author");
      clearOtherFields("author");
    },
    [clearOtherFields]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        search();
      }
    },
    [search]
  );

  const criterionLabel: Record<SearchCriterion, string> = {
    isbn: t("bookForm.searchByIsbn"),
    title: t("bookForm.searchByTitle"),
    author: t("bookForm.searchByAuthor"),
    none: "",
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Search className="size-4 text-primary" /> {t("bookForm.searchTitle")}
        </CardTitle>
        <CardDescription>{t("bookForm.searchDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div
          className={`grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end${loading ? " opacity-50" : ""}`}
        >
          <Field label={t("bookForm.searchIsbn")}>
            <Input
              value={isbn}
              onChange={handleIsbnChange}
              onKeyDown={handleKeyDown}
              placeholder="9788172234980"
              className="font-mono"
              inputMode="numeric"
              disabled={loading}
              aria-label={criterionLabel.isbn}
            />
          </Field>
          <Field label={t("bookForm.searchBookTitle")}>
            <Input
              value={title}
              onChange={handleTitleChange}
              onKeyDown={handleKeyDown}
              disabled={loading}
              aria-label={criterionLabel.title}
            />
          </Field>
          <Field label={t("bookForm.searchAuthor")}>
            <Input
              value={author}
              onChange={handleAuthorChange}
              onKeyDown={handleKeyDown}
              disabled={loading}
              aria-label={criterionLabel.author}
            />
          </Field>
          <Button onClick={search} disabled={loading} aria-busy={loading} className="min-w-[150px]">
            {loading ? <Loader2 className="animate-spin" /> : <Search />} {loading ? t("bookForm.searching") : t("bookForm.search")}
          </Button>
        </div>
        {criterion !== "none" && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium">{t("bookForm.searchingFor")}:</span>
            <span className="font-medium text-foreground">
              {criterion === "isbn" ? isbn : criterion === "title" ? title : author}
            </span>
          </div>
        )}
        {loading && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> {t("bookForm.searching")}
          </div>
        )}

        {error && (
          <div className="flex items-center gap-3 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-sm text-destructive">
            <AlertCircle className="size-4 shrink-0" />
            <div>{error}</div>
            <Button type="button" size="sm" onClick={search} disabled={loading}>
              {t("bookForm.retry")}
            </Button>
          </div>
        )}

        {result && (
          <div className="space-y-4">
            <ProviderStatus providers={result.providers} />
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-foreground">
                {result.candidates.length === 0 ? t("bookForm.noResults") : t("bookForm.resultsFound", { count: result.candidates.length })}
              </h2>
            </div>
            {result.candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("bookForm.noResults")}</p>
            ) : (
              <ul className="max-h-[60vh] overflow-y-auto space-y-2">
                {result.candidates.map((c) => {
                  const id = candidateId(c);
                  const selected = selectedId === id;
                  const exactIsbn = c.confidence === "exact-isbn";
                  const sources = c.sources.length > 1 ? t("bookForm.bothSources") : sourceLabel(c.sources[0] ?? c.source);
                  return (
                    <li key={id} className="group relative flex flex-col gap-2 rounded-lg border border-muted bg-card p-3 sm:flex-row sm:gap-3 shadow-sm transition-all hover:shadow-lg hover:-translate-y-1 ring-1 ring-inset ring-muted/20">
                      <div className="relative aspect-[2/3] w-20 h-[120px] shrink-0 rounded-lg overflow-hidden bg-muted">
                        {c.coverUrl && !selected ? (
                          <BookCover
                            title={c.title}
                            author={c.authors.join(", ")}
                            coverUrl={c.coverUrl}
                            size="sm"
                            className="size-full object-cover"
                          />
                        ) : (
                          <BookCover title={c.title} author={c.authors.join(", ")} coverUrl={null} size="sm" className="size-full" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="font-medium line-clamp-1">{c.title}</h3>
                          {exactIsbn && <Badge className="bg-emerald-500/10 text-emerald-700 border-emerald-200">{t("bookForm.exactIsbn")}</Badge>}
                          <ConfidenceBadge confidence={c.confidence} />
                        </div>
                        {c.subtitle && <p className="text-sm text-muted-foreground">{c.subtitle}</p>}
                        {c.authors.length > 0 && <p className="text-sm text-foreground">{c.authors.join(", ")}</p>}
                        <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
                          <Row label="ISBN-13" value={c.isbn13} />
                          <Row label="ISBN-10" value={c.isbn10} />
                          <Row label={t("bookFields.publisher")} value={c.publisher} />
                          {c.publishedYear && <Row label="Year" value={t("bookForm.editionYear", { year: c.publishedYear })} />}
                          {c.originalYear && <Row label="Original" value={t("bookForm.originalYear", { year: c.originalYear })} />}
                          <Row label={t("bookFields.pages")} value={c.pages} />
                          <Row label={t("bookFields.language")} value={languageName(c.language)} />
                          <Row label={t("bookFields.languageCode")} value={c.language?.toUpperCase()} />
                        </div>
                        {c.subjects && c.subjects.length > 0 && <Row label="Subjects" value={c.subjects.slice(0, 6).join(", ")} />}
                        <p className="text-xs text-muted-foreground">
                          {sources} · {t("bookForm.score", { score: c.score })}
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant={selected ? "secondary" : "outline"}
                          className={selected ? "bg-accent text-accent-foreground border-accent" : ""}
                          onClick={() => onSelect(c)}
                        >
                          {selected ? <Check className="size-4" /> : null} {selected ? t("bookForm.selectedEdition") : t("bookForm.selectEdition")}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </CardContent>
    </Card>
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
