"use client";

import { useState } from "react";
import { AlertCircle, Check, Loader2, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BookCover } from "@/components/book-cover";
import { useI18n } from "@/i18n/client";
import type { MetadataCandidate, MetadataSearchResult, MetadataSource, ProviderHealth } from "@/lib/book-metadata/types";

type Props = {
  onSelect: (candidate: MetadataCandidate) => void;
  selectedId?: string | null;
};

const sourceLabel = (source: MetadataSource) => (source === "google_books" ? "Google Books" : "Open Library");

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
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MetadataSearchResult | null>(null);

  const search = async (e?: React.FormEvent | React.MouseEvent | React.KeyboardEvent) => {
    e?.preventDefault();
    if (loading) return;
    if (!isbn.trim() && !title.trim()) {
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
          isbn: isbn.trim() || undefined,
          title: title.trim() || undefined,
          author: author.trim() || undefined,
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
              onChange={(e) => setIsbn(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  search();
                }
              }}
              placeholder="9788172234980"
              className="font-mono"
              inputMode="numeric"
              disabled={loading}
            />
          </Field>
          <Field label={t("bookForm.searchBookTitle")}>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  search();
                }
              }}
              disabled={loading}
            />
          </Field>
          <Field label={t("bookForm.searchAuthor")}>
            <Input
              value={author}
              onChange={(e) => setAuthor(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  e.stopPropagation();
                  search();
                }
              }}
              disabled={loading}
            />
          </Field>
          <Button onClick={search} disabled={loading} aria-busy={loading} className="min-w-[150px]">
            {loading ? <Loader2 className="animate-spin" /> : <Search />} {loading ? t("bookForm.searching") : t("bookForm.search")}
          </Button>
        </div>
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
          <div className="space-y-3">
            <ProviderStatus providers={result.providers} />
            {result.candidates.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("bookForm.noResults")}</p>
            ) : (
              <ul className="space-y-3">
                {result.candidates.map((c) => {
                  const id = candidateId(c);
                  const selected = selectedId === id;
                  const exactIsbn = c.confidence === "exact-isbn";
                  const sources = c.sources.length > 1 ? t("bookForm.bothSources") : sourceLabel(c.sources[0] ?? c.source);
                  return (
                    <li key={id} className="flex flex-col gap-3 rounded-lg border p-3 sm:flex-row">
                      {c.coverUrl && (
                        <BookCover title={c.title} author={c.authors.join(", ")} coverUrl={c.coverUrl} size="sm" className="w-16 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{c.title}</p>
                          {exactIsbn && <Badge className="bg-success/15 text-success">{t("bookForm.exactIsbn")}</Badge>}
                          <Badge variant="outline">{t("bookForm.confidence", { level: c.confidence })}</Badge>
                        </div>
                        {c.subtitle && <p className="text-sm text-muted-foreground">{c.subtitle}</p>}
                        {c.authors.length > 0 && <p className="text-sm">{c.authors.join(", ")}</p>}
                        <Row label="ISBN-13" value={c.isbn13} />
                        <Row label="ISBN-10" value={c.isbn10} />
                        <Row label={t("bookFields.publisher")} value={c.publisher} />
                        {c.publishedYear && <Row label="Year" value={t("bookForm.editionYear", { year: c.publishedYear })} />}
                        {c.originalYear && <Row label="Original" value={t("bookForm.originalYear", { year: c.originalYear })} />}
                        <Row label={t("bookFields.pages")} value={c.pages} />
                        <Row label={t("bookFields.language")} value={c.language} />
                        {c.subjects && c.subjects.length > 0 && <Row label="Subjects" value={c.subjects.slice(0, 6).join(", ")} />}
                        <p className="text-xs text-muted-foreground">
                          {sources} · {t("bookForm.score", { score: c.score })}
                        </p>
                        <Button type="button" size="sm" variant={selected ? "secondary" : "outline"} onClick={() => onSelect(c)}>
                          {selected ? <Check /> : null} {selected ? t("bookForm.selectedEdition") : t("bookForm.selectEdition")}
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
