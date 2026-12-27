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

  it("scores free-text title+author queries by how much of the candidate the words cover", () => {
    const query = { text: "dune frank herbert" };
    const right = scoreCandidate(base(), query, false);
    const wrongAuthor = scoreCandidate(base({ authors: ["Brian Herbert"] }), query, false);
    const sequel = scoreCandidate(base({ title: "Dune Messiah" }), query, false);
    expect(right).toBeGreaterThan(wrongAuthor);
    expect(right).toBeGreaterThan(sequel);
  });

  it("prefers English, Marathi and Hindi editions without letting language outrank relevance", () => {
    const query = { title: "Dune", author: "Frank Herbert" };
    const french = scoreCandidate(base({ language: "fr" }), query, false);
    for (const language of ["en", "eng", "English", "mr", "Marathi", "hi", "hin"]) {
      expect(scoreCandidate(base({ language }), query, false)).toBe(french + 6);
    }
    expect(scoreCandidate(base({ language: null }), query, false)).toBe(french);
    expect(scoreCandidate(base({ language: "es" }), query, false)).toBe(french);
    // A preferred-language edition with a weaker title still loses to a closer match in another language.
    const exactFrench = scoreCandidate(base({ language: "fr" }), query, false);
    const wrongTitleMarathi = scoreCandidate(base({ title: "Neuromancer", language: "mr" }), query, false);
    expect(exactFrench).toBeGreaterThan(wrongTitleMarathi);
  });

  it("promotes a borderline preferred-language edition across the high-confidence threshold", () => {
    const query = { title: "Dune", author: "Frank Herbert" };
    // Partial title (40) + partial author (21) + description (5) = 66 before any language bonus.
    const borderline = base({
      title: "Dune X",
      authors: ["Frank"],
      language: "fr",
      coverUrl: null,
      description: "x",
      isbn13: null,
      isbn10: null,
      source: "open_library",
    });
    expect(scoreCandidate(borderline, query, false)).toBe(66);
    expect(confidenceFor(scoreCandidate(borderline, query, false), false)).toBe("medium");
    const marathi = { ...borderline, language: "mr" };
    expect(scoreCandidate(marathi, query, false)).toBe(72);
    expect(confidenceFor(scoreCandidate(marathi, query, false), false)).toBe("high");
  });

  it("prefers Marathi and Hindi over English for Devanagari queries", () => {
    const query = { title: "पुस्तकं" };
    const english = scoreCandidate(base({ title: "पुस्तकं", language: "en" }), query, false);
    const marathi = scoreCandidate(base({ title: "पुस्तकं", language: "mr" }), query, false);
    const hindi = scoreCandidate(base({ title: "पुस्तकं", language: "hi" }), query, false);
    expect(marathi).toBe(english + 10);
    expect(hindi).toBe(english + 10);
    expect(marathi).toBeGreaterThan(english);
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
