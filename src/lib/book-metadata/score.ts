import { compactText, normalizeText, titleSimilarity, authorSimilarity } from "./normalize";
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

/** Deterministic 0-100+ score. Exact ISBN always gets a floor no title-only result can pass. */
export function scoreCandidate(result: MetadataProviderResult, query: MetadataQuery, exactIsbnMatch: boolean): number {
  let score = 0;
  const hasTitle = Boolean(normalizeText(query.title));
  if (hasTitle) score += titleSimilarity(query.title ?? "", result.title) * 50;
  if (normalizeText(query.author)) score += authorSimilarity(query.author ?? "", result.authors) * 30;

  if (result.coverUrl) score += 10;
  if (result.description) score += 5;
  if (result.isbn13 || result.isbn10) score += 5;
  if (result.source === "google_books") score += 2;
  if (isStudyGuide(result)) score -= 60;

  const qTitle = normalizeText(query.title);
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
