import { isPreferredLanguage, normalizeLanguage } from "@/lib/language-map";
import { compactText, normalizeText, textTokens, titleSimilarity, authorSimilarity } from "./normalize";
import type { MetadataCandidate, MetadataProviderResult, MetadataQuery } from "./types";

const STUDY_GUIDE_AUTHORS = [
  "cliffsnotes", "sparknotes", "bookrags", "shmoop", "gradesaver", "litcharts", "createspace",
];

const STUDY_GUIDE_TITLE_PHRASES = [
  "study guide", "cliffsnotes", "cliff's notes", "sparknotes", "companion", "for dummies",
  "barron's", "maxnotes", "reader's guide", "critical companion", "bookrags", "analysis of",
];

const STUDY_GUIDE_DESCRIPTION_PHRASES = [
  "study guide", "get your a", "cliff's notes", "spark notes", "book summary",
  "chapter summaries", "exam prep",
];

const EXACT_ISBN_SCORE_FLOOR = 200;

/** Small nudge so English/Marathi/Hindi editions rank above otherwise similar ones. */
export const PREFERRED_LANGUAGE_BONUS = 6;
/** Extra nudge for Marathi/Hindi when the query itself is typed in Devanagari. */
export const DEVANAGARI_LANGUAGE_BONUS = 4;
const DEVANAGARI = /[\u0900-\u097F]/;

function languageBonus(query: MetadataQuery, result: MetadataProviderResult): number {
  if (!isPreferredLanguage(result.language)) return 0;
  const language = normalizeLanguage(result.language);
  const queryText = [query.title, query.author, query.text].filter(Boolean).join(" ");
  if (!DEVANAGARI.test(queryText)) return PREFERRED_LANGUAGE_BONUS;
  // A Devanagari query belongs to Marathi/Hindi editions, so English gets no preference there.
  if (language === "mr" || language === "hi") return PREFERRED_LANGUAGE_BONUS + DEVANAGARI_LANGUAGE_BONUS;
  return 0;
}

export function isStudyGuide(result: MetadataProviderResult): boolean {
  const title = normalizeText(result.title);
  const description = normalizeText(result.description);
  for (const author of result.authors) {
    const a = compactText(author);
    if (STUDY_GUIDE_AUTHORS.some((guide) => a.includes(guide))) return true;
  }
  if (STUDY_GUIDE_TITLE_PHRASES.some((phrase) => title.includes(phrase))) return true;
  if (STUDY_GUIDE_DESCRIPTION_PHRASES.some((phrase) => description.includes(phrase))) return true;
  return false;
}

/** Free-form text has no title/author split, so score how much of the candidate the words cover. */
function textCoverage(queryText: string, result: MetadataProviderResult): { title: number; author: number } {
  const queryTokens = new Set(textTokens(queryText));
  const coverage = (values: string[]) => {
    const tokens = new Set(values.flatMap((v) => textTokens(v)));
    if (tokens.size === 0 || queryTokens.size === 0) return 0;
    let shared = 0;
    for (const token of tokens) if (queryTokens.has(token)) shared++;
    return shared / tokens.size;
  };
  return { title: coverage([result.title]), author: coverage(result.authors) };
}

/** Deterministic 0-100+ score. Exact ISBN always gets a floor no title-only result can pass. */
export function scoreCandidate(result: MetadataProviderResult, query: MetadataQuery, exactIsbnMatch: boolean): number {
  let score = 0;
  const hasTitle = Boolean(normalizeText(query.title));
  const hasAuthor = Boolean(normalizeText(query.author));
  const queryText = query.text ?? "";
  const textQuery = !hasTitle && !hasAuthor && Boolean(normalizeText(queryText));
  if (textQuery) {
    const coverage = textCoverage(queryText, result);
    score += coverage.title * 50 + coverage.author * 30;
  } else {
    if (hasTitle) score += titleSimilarity(query.title ?? "", result.title) * 50;
    if (hasAuthor) score += authorSimilarity(query.author ?? "", result.authors) * 30;
  }

  if (result.coverUrl) score += 10;
  if (result.description) score += 5;
  if (result.isbn13 || result.isbn10) score += 5;
  if (result.source === "google_books") score += 2;
  score += languageBonus(query, result);
  if (isStudyGuide(result)) score -= 60;

  const qTitle = normalizeText(hasTitle ? query.title : textQuery ? queryText : "");
  const rTitle = normalizeText(result.title);
  if (qTitle && rTitle.length > qTitle.length * 2.5 && qTitle.length < 30) score -= 15;

  if (exactIsbnMatch) score = Math.max(score + EXACT_ISBN_SCORE_FLOOR, EXACT_ISBN_SCORE_FLOOR);
  return Math.round(score * 10) / 10;
}

export function confidenceFor(score: number, exactIsbnMatch: boolean): MetadataCandidate["confidence"] {
  if (exactIsbnMatch) return "exact-isbn";
  if (score >= 70) return "high";
  if (score >= 40) return "medium";
  return "low";
}

/** Stable ordering: exact ISBN first, then score, then ISBN presence, then title/source/id. */
export function compareCandidates(a: MetadataCandidate, b: MetadataCandidate): number {
  const aExact = a.confidence === "exact-isbn" ? 1 : 0;
  const bExact = b.confidence === "exact-isbn" ? 1 : 0;
  if (aExact !== bExact) return bExact - aExact;
  if (a.score !== b.score) return b.score - a.score;
  const aIsbn = a.isbn13 || a.isbn10 ? 1 : 0;
  const bIsbn = b.isbn13 || b.isbn10 ? 1 : 0;
  if (aIsbn !== bIsbn) return bIsbn - aIsbn;
  return a.title.localeCompare(b.title) || a.sources.join(",").localeCompare(b.sources.join(","));
}
