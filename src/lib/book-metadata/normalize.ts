/**
 * Unicode-aware normalization. Keeps Devanagari and other scripts intact so Marathi,
 * Hindi and transliterated titles compare on equal terms with English titles.
 */
export function normalizeText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Compact form for exact or substring title comparison across scripts. */
export function compactText(raw: string | null | undefined): string {
  return normalizeText(raw).replace(/\s+/gu, "");
}

/** Splits normalized text into comparable tokens. Works for scripts without spaces too. */
export function textTokens(raw: string | null | undefined): string[] {
  const normalized = normalizeText(raw);
  if (!normalized) return [];
  if (normalized.includes(" ")) return normalized.split(" ").filter(Boolean);
  return [normalized];
}

/**
 * Title similarity in [0, 1]. Exact compact match wins; then containment; then token overlap
 * balanced with compact containment so short Devanagari titles are not penalized.
 */
export function titleSimilarity(query: string, candidate: string): number {
  const qCompact = compactText(query);
  const rCompact = compactText(candidate);
  if (!qCompact || !rCompact) return 0;
  if (qCompact === rCompact) return 1;

  const shorter = Math.min(qCompact.length, rCompact.length);
  const longer = Math.max(qCompact.length, rCompact.length);
  const containment = shorter / longer;
  if (qCompact.includes(rCompact) || rCompact.includes(qCompact)) {
    return Math.max(0.8, containment);
  }

  const qTokens = new Set(textTokens(query));
  const rTokens = new Set(textTokens(candidate));
  let shared = 0;
  for (const token of qTokens) if (rTokens.has(token)) shared++;
  const tokenScore = shared / Math.max(qTokens.size, rTokens.size, 1);
  return Math.max(tokenScore, containment * 0.8);
}

export function authorSimilarity(queryAuthor: string, candidateAuthors: string[]): number {
  const q = compactText(queryAuthor);
  if (!q) return 0;
  let best = 0;
  for (const author of candidateAuthors) {
    const a = compactText(author);
    if (!a) continue;
    if (q === a) return 1;
    const containment = Math.min(q.length, a.length) / Math.max(q.length, a.length);
    if (q.includes(a) || a.includes(q)) {
      best = Math.max(best, Math.max(0.7, containment));
    } else {
      const qTokens = new Set(textTokens(queryAuthor));
      const aTokens = new Set(textTokens(author));
      let shared = 0;
      for (const token of qTokens) if (aTokens.has(token)) shared++;
      best = Math.max(best, shared / Math.max(qTokens.size, aTokens.size, 1) * 0.7);
    }
  }
  return best;
}

/** Extracts a credible 4-digit publication year. */
export function extractYear(raw: string | number | null | undefined, maxYear = new Date().getFullYear() + 1): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw >= 1000 && raw <= maxYear ? raw : null;
  }
  if (!raw) return null;
  const matches = String(raw).match(/\b(\d{4})\b/g);
  if (!matches) return null;
  for (const match of matches) {
    const year = Number(match);
    if (year >= 1000 && year <= maxYear) return year;
  }
  return null;
}

/** Limits free-text subjects/categories without discarding non-Latin values. */
export function normalizeSubjects(subjects: (string | null | undefined)[] | null | undefined, limit = 10): string[] {
  if (!subjects) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const subject of subjects) {
    const clean = subject?.normalize("NFC").trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}
