import { describe, expect, it } from "vitest";
import {
  buildMetadataSearchQuery,
  detectMetadataSearchMode,
  looksLikeIsbn,
  pickAutoSelectCandidate,
} from "@/components/books/metadata-search";
import type { MetadataCandidate } from "@/lib/book-metadata/types";

function candidate(confidence: MetadataCandidate["confidence"], id: string): MetadataCandidate {
  return {
    source: "google_books",
    sources: ["google_books"],
    externalId: id,
    title: `Book ${id}`,
    authors: ["Author"],
    isbn13: "9780441013593",
    score: 0,
    confidence,
    matchedOn: "isbn",
  };
}

describe("unified metadata search input", () => {
  it("detects valid ISBN-13 and ISBN-10 values and normalizes them to ISBN-13", () => {
    expect(detectMetadataSearchMode("978-0-441-01359-3")).toEqual({ kind: "isbn", isbn: "9780441013593" });
    expect(detectMetadataSearchMode("0441013597")).toEqual({ kind: "isbn", isbn: "9780441013593" });
  });

  it("treats titles and invalid ISBN-like numbers as text searches", () => {
    expect(detectMetadataSearchMode("  Dune  ")).toEqual({ kind: "title", title: "Dune" });
    expect(detectMetadataSearchMode("9780441013594")).toEqual({ kind: "title", title: "9780441013594" });
    expect(detectMetadataSearchMode("   ")).toBeNull();
  });

  it("ignores a typed ISBN prefix", () => {
    expect(detectMetadataSearchMode("ISBN 978-0-441-01359-3")).toEqual({ kind: "isbn", isbn: "9780441013593" });
    expect(detectMetadataSearchMode("isbn: 0441013597")).toEqual({ kind: "isbn", isbn: "9780441013593" });
    expect(detectMetadataSearchMode("ISBN-13: 9780441013593")).toEqual({ kind: "isbn", isbn: "9780441013593" });
  });

  it("flags complete-looking ISBNs whose check digit is wrong", () => {
    expect(looksLikeIsbn("9780441013594")).toBe(true);
    expect(looksLikeIsbn("ISBN 0-441-01359-8")).toBe(true);
    expect(looksLikeIsbn("0441013597")).toBe(true);
    expect(looksLikeIsbn("Dune")).toBe(false);
    expect(looksLikeIsbn("978044101359")).toBe(false);
  });

  it("builds one query for ISBN or title, with an optional author refinement", () => {
    expect(buildMetadataSearchQuery("9780441013593", "Frank Herbert")).toEqual({ isbn: "9780441013593" });
    expect(buildMetadataSearchQuery("Dune", "  Frank Herbert ")).toEqual({ title: "Dune", author: "Frank Herbert" });
    expect(buildMetadataSearchQuery("Dune", "  ")).toEqual({ title: "Dune" });
    expect(buildMetadataSearchQuery("dune frank herbert")).toEqual({ text: "dune frank herbert" });
    expect(buildMetadataSearchQuery("  ")).toBeNull();
  });

  it("auto-selects only one unambiguous exact ISBN match", () => {
    const exact = candidate("exact-isbn", "exact");
    expect(pickAutoSelectCandidate([candidate("high", "fuzzy"), exact])).toBe(exact);
    expect(pickAutoSelectCandidate([exact, candidate("exact-isbn", "second")])).toBeNull();
    expect(pickAutoSelectCandidate([candidate("high", "fuzzy")])).toBeNull();
  });
});
