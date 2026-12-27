import { describe, expect, it } from "vitest";
import { authorSimilarity, compactText, extractYear, normalizeSubjects, normalizeText, titleSimilarity } from "@/lib/book-metadata/normalize";

describe("Unicode-aware normalization", () => {
  it("keeps Devanagari and other scripts intact", () => {
    expect(normalizeText("  पुस्तकं!  ")).toBe("पुस्तकं");
    expect(compactText("रामायणम् — भाग १")).toBe("रामायणम्भाग१");
    expect(normalizeText("Dune: पार्ट १")).toBe("dune पार्ट १");
  });

  it("scores exact and partial titles across scripts", () => {
    expect(titleSimilarity("पुस्तकं", "पुस्तकं")).toBe(1);
    expect(titleSimilarity("Dune", "Dune: Message to the Universe")).toBeGreaterThanOrEqual(0.8);
    expect(titleSimilarity("Dune", "The Great Gatsby")).toBeLessThan(0.3);
  });

  it("scores author similarity including Indian names", () => {
    expect(authorSimilarity("विश्वनाथ मेळघाटकर", ["विश्वनाथ मेळघाटकर"])).toBe(1);
    expect(authorSimilarity("Arundhati Roy", ["Arundhati Roy"])).toBe(1);
    expect(authorSimilarity("Arundhati Roy", ["CliffsNotes"])).toBe(0);
  });

  it("extracts credible years and dedupes subjects", () => {
    expect(extractYear("1925")).toBe(1925);
    expect(extractYear("March 2011")).toBe(2011);
    expect(extractYear("not a year")).toBeNull();
    expect(extractYear("999")).toBeNull();
    expect(normalizeSubjects(["Fiction", "Fiction", "साहित्य", null])).toEqual(["Fiction", "साहित्य"]);
  });
});
