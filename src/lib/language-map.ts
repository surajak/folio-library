/** Central mapping of ISO 639-1 language codes to human-readable display names.
 *  Original language codes are preserved in stored data and API contracts;
 *  this utility is for display and comparison.
 */
const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  mr: "Marathi",
  hi: "Hindi",
  gu: "Gujarati",
  bn: "Bengali",
  ta: "Tamil",
  te: "Telugu",
  kn: "Kannada",
  ml: "Malayalam",
  sa: "Sanskrit",
  es: "Spanish",
  fr: "French",
  de: "German",
  it: "Italian",
  pt: "Portuguese",
  ru: "Russian",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
  ar: "Arabic",
  ur: "Urdu",
  ne: "Nepali",
  pa: "Punjabi",
  or: "Odia",
  as: "Assamese",
  mni: "Manipuri",
  sd: "Sindhi",
  kok: "Konkani",
};

/** ISO 639-2/B and 639-2/T three-letter codes (as used by Open Library and MARC records). */
const ISO_639_2_TO_1: Record<string, string> = {
  eng: "en",
  mar: "mr",
  hin: "hi",
  guj: "gu",
  ben: "bn",
  tam: "ta",
  tel: "te",
  kan: "kn",
  mal: "ml",
  san: "sa",
  spa: "es",
  fre: "fr",
  fra: "fr",
  ger: "de",
  deu: "de",
  ita: "it",
  por: "pt",
  rus: "ru",
  jpn: "ja",
  kor: "ko",
  chi: "zh",
  zho: "zh",
  ara: "ar",
  urd: "ur",
  nep: "ne",
  pan: "pa",
  ori: "or",
  asm: "as",
  snd: "sd",
  kok: "kok",
  mni: "mni",
};

const CODES_BY_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(LANGUAGE_NAMES).map(([code, name]) => [name.toLowerCase(), code]),
);

/** Languages the library prefers when ranking editions and catalogue results. */
export const PREFERRED_LANGUAGES = ["en", "mr", "hi"] as const;
export type PreferredLanguage = (typeof PREFERRED_LANGUAGES)[number];
const PREFERRED_SET: ReadonlySet<string> = new Set(PREFERRED_LANGUAGES);

/** Canonical ISO 639-1 code for ISO codes ("en", "eng", "en-US") and names ("English"); null when unknown. */
export function normalizeLanguage(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const key = raw.toLowerCase().trim().replace(/[._]/g, "-");
  if (!key) return null;
  const base = key.split("-")[0];
  for (const candidate of key === base ? [key] : [key, base]) {
    if (LANGUAGE_NAMES[candidate]) return candidate;
    const iso2 = ISO_639_2_TO_1[candidate];
    if (iso2) return iso2;
    const fromName = CODES_BY_NAME[candidate];
    if (fromName) return fromName;
  }
  return null;
}

export function isPreferredLanguage(raw: string | null | undefined): boolean {
  const code = normalizeLanguage(raw);
  return code !== null && PREFERRED_SET.has(code);
}

/** Every common way a language can be stored in free-text columns: ISO-2, ISO-3 and display name. */
export function languageSpellings(code: PreferredLanguage | string): string[] {
  const normalized = normalizeLanguage(code) ?? code.toLowerCase().trim();
  const spellings = new Set<string>([code.toLowerCase().trim(), normalized]);
  const name = LANGUAGE_NAMES[normalized];
  if (name) spellings.add(name.toLowerCase());
  for (const [iso3, iso2] of Object.entries(ISO_639_2_TO_1)) {
    if (iso2 === normalized) spellings.add(iso3);
  }
  return [...spellings].filter(Boolean);
}

/** Display a human-readable language name, falling back to the original code
 *  (uppercased) when unknown. Returns undefined for empty/undefined input. */
export function languageName(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  const normalized = normalizeLanguage(code);
  if (normalized) return LANGUAGE_NAMES[normalized] ?? code.toUpperCase();
  return code.toUpperCase();
}
