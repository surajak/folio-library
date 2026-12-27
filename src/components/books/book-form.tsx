"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { BookCover } from "@/components/book-cover";
import { MetadataSearch } from "@/components/books/metadata-search";
import type { MetadataCandidate } from "@/lib/book-metadata/types";
import { languageName, normalizeLanguage } from "@/lib/language-map";
import { createBook, updateBook } from "@/lib/actions/books";
import { generateCatalogueEntry } from "@/lib/ai-client";
import { aiErrorMessage } from "@/lib/ai-messages";
import { useI18n } from "@/i18n/client";
import type { BookInput } from "@/lib/validation";

export type BookFormValues = {
  title: string;
  author: string;
  isbn: string;
  genre: string;
  tags: string;
  publishedYear: string;
  publisher: string;
  pages: string;
  language: string;
  description: string;
  coverUrl: string;
  copies: string;
  location: string;
};

export const EMPTY_BOOK: BookFormValues = {
  title: "",
  author: "",
  isbn: "",
  genre: "",
  tags: "",
  publishedYear: "",
  publisher: "",
  pages: "",
  language: "English",
  description: "",
  coverUrl: "",
  copies: "1",
  location: "",
};

export function BookForm({
  bookId,
  initial,
  genres,
  aiAvailable,
}: {
  bookId?: string;
  initial: BookFormValues;
  genres: string[];
  aiAvailable: boolean;
}) {
  const router = useRouter();
  const i18n = useI18n();
  const { t } = i18n;
  const [v, setV] = useState(initial);
  const [saving, startSave] = useTransition();
  const [aiFilling, setAiFilling] = useState(false);
  const [filled, setFilled] = useState<Set<string>>(new Set());
  const [selectedCandidate, setSelectedCandidate] = useState<string | null>(null);
  const [selectedMeta, setSelectedMeta] = useState<MetadataCandidate | null>(null);

  const applyCandidate = (c: MetadataCandidate) => {
    const key = `${c.isbn13 ?? c.isbn10 ?? ""}:${c.source}:${c.externalId}:${c.title}`;
    setSelectedCandidate(key);
    setSelectedMeta(c);
    setV((s) => ({
      ...s,
      title: c.title || s.title,
      author: c.authors.join(", ") || s.author,
      isbn: c.isbn13 || c.isbn10 || s.isbn,
      publishedYear: c.publishedYear ? String(c.publishedYear) : s.publishedYear,
      publisher: c.publisher || s.publisher,
      pages: c.pages ? String(c.pages) : s.pages,
      language: languageName(c.language) ?? s.language,
      description: c.description || s.description,
      coverUrl: c.coverUrl || s.coverUrl,
      genre: c.subjects?.[0] || s.genre,
      tags: c.subjects?.slice(0, 6).join(", ") || s.tags,
    }));
    setFilled(new Set(["title", "author", "isbn", "publishedYear", "publisher", "pages", "language", "description", "coverUrl", "genre", "tags"]));
  };

  const set = (k: keyof BookFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setV((s) => ({ ...s, [k]: e.target.value }));

  const needsAi = aiAvailable && Boolean(selectedMeta) && (!v.description.trim() || !v.genre.trim() || !v.tags.trim());

  const completeWithAi = async () => {
    if (!aiAvailable || !v.title.trim() || !v.author.trim()) return;
    setAiFilling(true);
    try {
      const ai = await generateCatalogueEntry(
        {
          title: v.title,
          author: v.author,
          isbn: v.isbn || undefined,
          notes: [v.publisher, v.publishedYear, selectedMeta?.subjects?.slice(0, 6).join(", ")].filter(Boolean).join(" · "),
        },
        genres,
      );
      const merged = { ...v };
      const before = new Set(filled);
      const changed = new Set(filled);
      const fill = (k: keyof BookFormValues, value: unknown) => {
        if (value === undefined || value === null || value === "") return;
        // Only fill blanks, so we never overwrite something the librarian typed.
        if (merged[k] && !(k === "language" && merged[k] === "English")) return;
        merged[k] = Array.isArray(value) ? value.join(", ") : String(value);
        changed.add(k);
      };
      fill("description", ai.description);
      fill("genre", ai.genre);
      fill("tags", ai.tags);
      fill("publishedYear", ai.publishedYear);
      fill("language", ai.language);
      setV(merged);
      setFilled(changed);
      const added = [...changed].filter((k) => !before.has(k)).length;
      if (added > 0) toast.success(t("bookForm.aiFilled", { count: added }), { description: t("bookForm.aiReview") });
      else toast.info(t("bookForm.aiNothing"));
    } catch (err) {
      toast.error(aiErrorMessage(i18n, err, "bookForm.aiFailed"));
    } finally {
      setAiFilling(false);
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input: BookInput = { ...v };
    startSave(async () => {
      const res = bookId ? await updateBook(bookId, input) : await createBook(input);
      if (res.ok) {
        toast.success(res.message);
        router.push(`/books/${res.data?.id ?? bookId}`);
      } else toast.error(res.error);
    });
  };

  const hl = (k: string) => (filled.has(k) ? "ring-2 ring-primary/30 bg-accent/30" : "");

  return (
    <form onSubmit={submit} className="grid gap-6 lg:grid-cols-[1fr_280px]">
      <div className="space-y-6">
        <div className="space-y-3">
          <MetadataSearch onSelect={applyCandidate} selectedId={selectedCandidate} />
          {needsAi && (
            <div className="flex flex-col gap-2 rounded-lg border border-primary/20 bg-accent/30 p-3 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground">{t("bookForm.aiCompleteHint")}</p>
              <Button type="button" size="sm" variant="outline" onClick={completeWithAi} disabled={aiFilling}>
                {aiFilling ? <Loader2 className="animate-spin" /> : <Sparkles />}
                {aiFilling ? t("bookForm.aiWriting") : t("bookForm.aiComplete")}
              </Button>
            </div>
          )}
        </div>

        <Card>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label={t("bookFields.title")} required className="sm:col-span-2">
              <Input value={v.title} onChange={set("title")} required className={hl("title")} />
            </Field>
            <Field label={t("bookFields.author")} required className="sm:col-span-2">
              <Input value={v.author} onChange={set("author")} required className={hl("author")} />
            </Field>
            <Field label={t("bookFields.genre")}>
              <Input value={v.genre} onChange={set("genre")} list="genre-options" className={hl("genre")} />
              <datalist id="genre-options">
                {genres.map((g) => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            </Field>
            <Field label={t("bookFields.tags")} hint={t("bookForm.commaSeparated")}>
              <Input value={v.tags} onChange={set("tags")} placeholder={t("bookForm.tagsPlaceholder")} className={hl("tags")} />
            </Field>
            <Field label={t("bookForm.year")}>
              <Input value={v.publishedYear} onChange={set("publishedYear")} inputMode="numeric" className={hl("publishedYear")} />
            </Field>
            <Field label={t("bookFields.publisher")}>
              <Input value={v.publisher} onChange={set("publisher")} className={hl("publisher")} />
            </Field>
            <Field label={t("bookFields.pages")}>
              <Input value={v.pages} onChange={set("pages")} inputMode="numeric" className={hl("pages")} />
            </Field>
            <Field label={t("bookFields.language")}>
              <Input value={v.language} onChange={set("language")} className={hl("language")} />
              {v.language &&
                normalizeLanguage(v.language) &&
                languageName(v.language)?.toLowerCase() !== v.language.trim().toLowerCase() && (
                  <p className="text-xs text-muted-foreground">{languageName(v.language)}</p>
                )}
            </Field>
            <Field label={t("bookFields.description")} className="sm:col-span-2">
              <Textarea value={v.description} onChange={set("description")} rows={5} className={hl("description")} />
            </Field>
            <Field label={t("bookFields.coverUrl")} className="sm:col-span-2">
              <Input value={v.coverUrl} onChange={set("coverUrl")} placeholder="https://…" className={hl("coverUrl")} />
            </Field>
          </CardContent>
        </Card>
      </div>

      <div className="space-y-6 sticky top-4">
        <BookCover title={v.title || t("bookForm.untitled")} author={v.author || t("bookForm.unknownAuthor")} coverUrl={v.coverUrl} size="lg" className="mx-auto w-48 lg:w-full" key={v.coverUrl} />
        <Card>
          <CardContent className="grid gap-4">
            {bookId ? (
              <p className="text-sm text-muted-foreground">{t("bookForm.copiesOnBookPage")}</p>
            ) : (
              <Field label={t("bookFields.copies")} required hint={t("bookForm.copiesHint")}>
                <Input type="number" min={1} max={50} value={v.copies} onChange={set("copies")} required />
              </Field>
            )}
            <Field label={t("bookFields.location")} hint={t("bookForm.locationHint")}>
              <Input value={v.location} onChange={set("location")} className="font-mono" />
            </Field>
          </CardContent>
        </Card>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" className="flex-1" onClick={() => router.back()}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" className="flex-1" disabled={saving}>
            {saving && <Loader2 className="animate-spin" />} {bookId ? t("bookForm.saveChanges") : t("shell.addBook")}
          </Button>
        </div>
      </div>
    </form>
  );
}

function Field({
  label,
  hint,
  required,
  className,
  children,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`grid gap-1.5 ${className ?? ""}`}>
      <Label className="flex items-baseline justify-between">
        <span>
          {label}
          {required && <span className="text-destructive"> *</span>}
        </span>
        {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
      </Label>
      {children}
    </div>
  );
}
