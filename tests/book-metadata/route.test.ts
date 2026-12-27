import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MetadataSearchResult } from "@/lib/book-metadata/types";
import type { CurrentUser } from "@/lib/session";

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  searchBookMetadata: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock("@/lib/book-metadata/service", () => ({ searchBookMetadata: mocks.searchBookMetadata }));

const asRole = (role: "admin" | "librarian" | "member" | null) => {
  mocks.getCurrentUser.mockResolvedValue(role ? ({ id: "u1", role, name: "User", email: "u@test.local" } as CurrentUser) : null);
};

const post = async (body: unknown) =>
  (await import("@/app/api/books/metadata-search/route")).POST(
    new Request("http://localhost/api/books/metadata-search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );

const okResult: MetadataSearchResult = {
  query: { isbn: "9780441013593" },
  candidates: [
    {
      source: "google_books",
      sources: ["google_books", "open_library"],
      externalId: "g1",
      title: "Dune",
      authors: ["Frank Herbert"],
      isbn13: "9780441013593",
      publishedYear: 2011,
      originalYear: 1965,
      publisher: "Ace",
      language: "en",
      coverUrl: "https://example.com/cover.jpg",
      score: 220,
      confidence: "exact-isbn",
      matchedOn: "isbn",
    },
  ],
  providers: [
    { source: "google_books", ok: true },
    { source: "open_library", ok: true },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.searchBookMetadata.mockResolvedValue(okResult);
});

describe("POST /api/books/metadata-search", () => {
  it("rejects unauthenticated callers before touching any provider", async () => {
    asRole(null);
    const res = await post({ isbn: "9780441013593" });
    expect(res.status).toBe(403);
    expect(mocks.searchBookMetadata).not.toHaveBeenCalled();
  });

  it("rejects members before touching any provider (quota protection)", async () => {
    asRole("member");
    const res = await post({ isbn: "9780441013593" });
    expect(res.status).toBe(403);
    expect(mocks.searchBookMetadata).not.toHaveBeenCalled();
  });

  it("allows librarians and admins", async () => {
    for (const role of ["librarian", "admin"] as const) {
      asRole(role);
      const res = await post({ isbn: "9780441013593" });
      expect(res.status).toBe(200);
    }
    expect(mocks.searchBookMetadata).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid or empty requests", async () => {
    asRole("librarian");
    expect((await post({})).status).toBe(400);
    expect((await post({ title: "   " })).status).toBe(400);
    expect((await post({ title: "x".repeat(301) })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);
    expect(mocks.searchBookMetadata).not.toHaveBeenCalled();
  });

  it("forwards free-text title+author queries", async () => {
    asRole("librarian");
    const res = await post({ text: "  dune frank herbert  " });
    expect(res.status).toBe(200);
    expect(mocks.searchBookMetadata).toHaveBeenCalledWith(expect.objectContaining({ text: "dune frank herbert" }));
    expect((await post({ text: "   " })).status).toBe(400);
  });

  it("returns ranked candidates, confidence, edition info and provider health", async () => {
    asRole("admin");
    const res = await post({ isbn: "9780441013593", title: "Dune" });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.candidates).toHaveLength(1);
    expect(data.candidates[0]).toMatchObject({
      title: "Dune",
      confidence: "exact-isbn",
      publishedYear: 2011,
      originalYear: 1965,
      isbn13: "9780441013593",
    });
    expect(data.providers).toHaveLength(2);
    expect(mocks.searchBookMetadata).toHaveBeenCalledWith({ isbn: "9780441013593", title: "Dune", author: undefined });
  });

  it("returns provider health when providers fail instead of throwing", async () => {
    asRole("librarian");
    mocks.searchBookMetadata.mockResolvedValue({
      query: { title: "Dune" },
      candidates: [],
      providers: [
        { source: "google_books", ok: false, reason: "rate-limited" },
        { source: "open_library", ok: false, reason: "timeout" },
      ],
    });
    const res = await post({ title: "Dune" });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.candidates).toEqual([]);
    expect(data.providers).toMatchObject([{ ok: false, reason: "rate-limited" }, { ok: false, reason: "timeout" }]);
  });
});
