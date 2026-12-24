/** Removes hyphens, spaces and non-ISBN characters, keeping the ISBN-10 check digit X. */
export function normalizeIsbn(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw.replace(/[^0-9Xx]/g, "").toUpperCase();
}

export function isValidIsbn10(isbn: string): boolean {
  if (!/^\d{9}[\dX]$/.test(isbn)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (10 - i) * Number(isbn[i]);
  const check = isbn[9] === "X" ? 10 : Number(isbn[9]);
  return (sum + check) % 11 === 0;
}

export function isValidIsbn13(isbn: string): boolean {
  if (!/^\d{13}$/.test(isbn)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(isbn[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10 === Number(isbn[12]);
}

export function normalizeIsbn13(raw: string | null | undefined): string | null {
  const isbn = normalizeIsbn(raw);
  if (isValidIsbn13(isbn)) return isbn;
  if (isValidIsbn10(isbn)) return isbn10ToIsbn13(isbn);
  return null;
}

export function isbn10ToIsbn13(isbn10: string): string | null {
  if (!isValidIsbn10(isbn10)) return null;
  const body = "978" + isbn10.slice(0, 9);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body[i]) * (i % 2 === 0 ? 1 : 3);
  return body + String((10 - (sum % 10)) % 10);
}

export function isbn13ToIsbn10(isbn13: string): string | null {
  if (!isValidIsbn13(isbn13)) return null;
  if (!isbn13.startsWith("978")) return null;
  const body = isbn13.slice(3, 12);
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (10 - i) * Number(body[i]);
  const check = (11 - (sum % 11)) % 11;
  return body + (check === 10 ? "X" : String(check));
}

export type NormalizedIsbn = {
  isbn10?: string;
  isbn13?: string;
  /** Canonical key for edition identity: ISBN-13 when available, else ISBN-10. */
  key?: string;
};

/** Normalizes any ISBN input into validated ISBN-10, ISBN-13 and an edition key. */
export function normalizeEditionIsbn(raw: string | null | undefined): NormalizedIsbn {
  const isbn = normalizeIsbn(raw);
  if (isValidIsbn13(isbn)) {
    return { isbn13: isbn, isbn10: isbn13ToIsbn10(isbn) ?? undefined, key: isbn };
  }
  if (isValidIsbn10(isbn)) {
    return { isbn10: isbn, isbn13: isbn10ToIsbn13(isbn) ?? undefined, key: isbn10ToIsbn13(isbn) ?? isbn };
  }
  return {};
}
