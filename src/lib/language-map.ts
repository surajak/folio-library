/** Central mapping of ISO 639-1 language codes to human-readable display names.
 *  Original language codes are preserved in stored data and API contracts;
 *  this utility is for display only.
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

/** Display a human-readable language name, falling back to the original code
 *  (uppercased) when unknown. Returns undefined for empty/undefined input. */
export function languageName(code: string | null | undefined): string | undefined {
  if (!code) return undefined;
  const key = code.toLowerCase().trim();
  return LANGUAGE_NAMES[key] ?? code.toUpperCase();
}
