import { describe, expect, it } from "vitest";
import { isPreferredLanguage, languageName, languageSpellings, normalizeLanguage } from "@/lib/language-map";

describe("language normalisation", () => {
  it("normalises ISO codes, MARC codes, names and region variants", () => {
    expect(normalizeLanguage("en")).toBe("en");
    expect(normalizeLanguage("ENG")).toBe("en");
    expect(normalizeLanguage("English")).toBe("en");
    expect(normalizeLanguage("en-IN")).toBe("en");
    expect(normalizeLanguage("mr")).toBe("mr");
    expect(normalizeLanguage("mar")).toBe("mr");
    expect(normalizeLanguage("Marathi")).toBe("mr");
    expect(normalizeLanguage("hin")).toBe("hi");
    expect(normalizeLanguage("Hindi")).toBe("hi");
    expect(normalizeLanguage("fre")).toBe("fr");
    expect(normalizeLanguage("Klingon")).toBeNull();
    expect(normalizeLanguage("  ")).toBeNull();
    expect(normalizeLanguage(null)).toBeNull();
  });

  it("recognises only English, Marathi and Hindi as preferred languages", () => {
    expect(isPreferredLanguage("en")).toBe(true);
    expect(isPreferredLanguage("Marathi")).toBe(true);
    expect(isPreferredLanguage("hin")).toBe(true);
    expect(isPreferredLanguage("French")).toBe(false);
    expect(isPreferredLanguage(null)).toBe(false);
  });

  it("shows readable names for codes and keeps unknown values visible", () => {
    expect(languageName("en")).toBe("English");
    expect(languageName("eng")).toBe("English");
    expect(languageName("English")).toBe("English");
    expect(languageName("mr")).toBe("Marathi");
    expect(languageName("xyz")).toBe("XYZ");
    expect(languageName("")).toBeUndefined();
    expect(languageName(null)).toBeUndefined();
  });

  it("lists every common stored spelling for a language", () => {
    expect(languageSpellings("mr").sort()).toEqual(["mar", "marathi", "mr"]);
    expect(languageSpellings("en").sort()).toEqual(["en", "eng", "english"]);
    expect(languageSpellings("hi").sort()).toEqual(["hi", "hin", "hindi"]);
  });
});
