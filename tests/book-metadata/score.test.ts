import { describe, expect, it } from "vitest";
import { compareCandidates, confidenceFor, isStudyGuide, scoreCandidate } from "@/lib/book-metadata/score";
import type { MetadataCandidate, MetadataProviderResult } from "@/lib/book-metadata/types";

const base = (overrides: Partial<MetadataProviderResult> = {}): MetadataProviderResult => ({
  source: "google_books",
  externalId: "g1",
  title: "Dune",
  authors: ["Frank Herbert"],
  isbn13: "9780441013593",
  publishedYear: 1965,
  coverUrl: "https://example.com/cover.jpg",
  description: "Desert planet epic",
  ...overrides,
});

describe("deterministic scoring", () => {
  it("gives exact ISBN matches a higher score and confidence than any title-only result", () => {
    const query = { isbn: "9780441013593", title: "Dune" };
    const exact = scoreCandidate(base(), query, true);
    const titleOnly = scoreCandidate(base(), query, false);
    expect(exact).toBeGreaterThan(titleOnly);
    expect(confidenceFor(exact, true)).toBe("exact-isbn");
    expect(confidenceFor(titleOnly, false)).toBe("high");
  });

  it("rewards title and author similarity", () => {
    const query = { title: "Dune", author: "Frank Herbert" };
    const good = scoreCandidate(base(), query, false);
    const wrongAuthor = scoreCandidate(base({ authors: ["Someone Else"] }), query, false);
    const wrongTitle = scoreCandidate(base({ title: "Neuromancer" }), query, false);
    expect(good).toBeGreaterThan(wrongAuthor);
    expect(good).toBeGreaterThan(wrongTitle);
  });

  it("penalizes study guides and inflated titles", () => {
    const query = { title: "Dune", author: "Frank Herbert" };
    const good = scoreCandidate(base(), query, false);
    const guide = scoreCandidate(base({ title: "Dune Study Guide", authors: ["SparkNotes"] }), query, false);
    const inflated = scoreCandidate(base({ title: "Dune: A Complete Annotated Companion and Analysis of Every Chapter" }), query, false);
    expect(isStudyGuide(base({ authors: ["SparkNotes"] }))).toBe(true);
    expect(guide).toBeLessThan(good - 50);
    expect(inflated).toBeLessThan(good);
  });

  it("orders exact ISBN candidates first, then score, then ISBN availability", () => {
    const exact = { ...base(), sources: ["google_books"], score: 250, confidence: "exact-isbn", matchedOn: "isbn" } as MetadataCandidate;
    const high = { ...base({ isbn13: null, isbn10: null }), sources: ["open_library"], score: 95, confidence: "high", matchedOn: "title" } as MetadataCandidate;
    const low = { ...base({ title: "Other" }), sources: ["open_library"], score: 20, confidence: "low", matchedOn: "title" } as MetadataCandidate;
    expect([low, high, exact].sort(compareCandidates)).toEqual([exact, high, low]);
  });
});
