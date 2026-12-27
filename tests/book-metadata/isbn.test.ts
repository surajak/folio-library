import { describe, expect, it } from "vitest";
import { isbn10ToIsbn13, isbn13ToIsbn10, isValidIsbn10, isValidIsbn13, normalizeEditionIsbn, normalizeIsbn } from "@/lib/book-metadata/isbn";

describe("ISBN handling", () => {
  it("normalizes hyphens, spaces and lowercase X", () => {
    expect(normalizeIsbn(" 0-306-40615-2 ")).toBe("0306406152");
    expect(normalizeIsbn("0-8044-2957-x")).toBe("080442957X");
  });

  it("validates ISBN-10 and ISBN-13 check digits", () => {
    expect(isValidIsbn10("0306406152")).toBe(true);
    expect(isValidIsbn10("080442957X")).toBe(true);
    expect(isValidIsbn10("0306406153")).toBe(false);
    expect(isValidIsbn13("9780306406157")).toBe(true);
    expect(isValidIsbn13("9780306406158")).toBe(false);
  });

  it("converts between ISBN-10 and ISBN-13", () => {
    expect(isbn10ToIsbn13("0306406152")).toBe("9780306406157");
    expect(isbn13ToIsbn10("9780306406157")).toBe("0306406152");
    expect(isbn13ToIsbn10("9790306406157")).toBeNull();
  });

  it("returns a canonical edition key for either ISBN form", () => {
    expect(normalizeEditionIsbn("0-306-40615-2")).toEqual({ isbn10: "0306406152", isbn13: "9780306406157", key: "9780306406157" });
    expect(normalizeEditionIsbn("9780306406157").key).toBe("9780306406157");
    expect(normalizeEditionIsbn("not-an-isbn")).toEqual({});
  });
});
