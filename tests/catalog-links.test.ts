import { describe, expect, test } from "vitest";
import { catalogFilterHref } from "@/lib/catalog-links";

describe("catalog filter links", () => {
  test.each([
    ["genre", "Science Fiction", "/catalog?genre=Science+Fiction"],
    ["q", "Ursula K. Le Guin", "/catalog?q=Ursula+K.+Le+Guin"],
    ["q", "#science & nature", "/catalog?q=%23science+%26+nature"],
  ] as const)("creates a valid catalogue URL for %s filter", (filter, value, expected) => {
    const href = catalogFilterHref(filter, value);
    const url = new URL(href, "https://folio.test");

    expect(href).toBe(expected);
    expect(url.pathname).toBe("/catalog");
    expect(url.searchParams.get(filter)).toBe(value);
  });
});
