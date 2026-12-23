import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLibrarySettings } from "@/lib/settings";
import { searchBooks } from "@/lib/library";
import { sendEmail } from "@/lib/email";
import { sendInvitationEmail, buildInvitationEmail, type InvitationEmailData } from "@/lib/invitation-email";
import type { DB } from "@/lib/db/client";
import type { Invitation } from "@/lib/db/schema";

vi.mock("@/lib/settings", () => ({ getLibrarySettings: vi.fn() }));
vi.mock("@/lib/library", () => ({ searchBooks: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }));

it("is wired into the invitation action", () => {
  const source = readFileSync(join(process.cwd(), "src/lib/actions/invitations.ts"), "utf8");
  expect(source).toContain("sendInvitationEmail");
  expect(source.indexOf("sendInvitationEmail(db, invite)")).toBeGreaterThan(source.indexOf("createInvitation(db"));
});

const invitation: Invitation = {
  id: "invitation-id",
  email: "asha.rao@example.com",
  role: "member",
  status: "active",
  expiresAt: new Date("2026-12-28T10:00:00Z"),
  createdBy: "inviter-id",
  claimedBy: null,
  claimedAt: null,
  createdAt: new Date("2026-12-21T10:00:00Z"),
  updatedAt: new Date("2026-12-21T10:00:00Z"),
};

function createDb(inviter: { name: string | null; email: string } | null) {
  const limit = vi.fn().mockResolvedValue(inviter ? [inviter] : []);
  const where = vi.fn().mockReturnValue({ limit });
  const from = vi.fn().mockReturnValue({ where });
  return { db: { select: vi.fn().mockReturnValue({ from }) } as unknown as DB, limit };
}

const senderLibrary = {
  id: "library-id",
  name: "KTPS Library",
  slug: "ktps",
  code: "KTPS",
  tagline: null,
  loanDays: 14,
  maxLoans: 5,
  maxRenewals: 2,
  holdPickupDays: 3,
  finePerDayCents: 25,
  fineGraceDays: 0,
  maxFineCents: 1000,
  lostItemFeeCents: 2000,
  blockAtCents: 500,
  currency: "USD",
  createdAt: new Date("2026-12-21T10:00:00Z"),
};

const senderBook: Awaited<ReturnType<typeof searchBooks>>[number] = {
  id: "book-id",
  title: "Pride and Prejudice",
  author: "Jane Austen",
  isbn: null,
  genre: null,
  tags: [],
  publishedYear: 1813,
  publisher: null,
  pages: null,
  language: "English",
  coverUrl: "https://covers.example/p.png",
  location: null,
  createdAt: new Date("2026-12-21T10:00:00Z"),
  totalCopies: 1,
  activeLoans: 0,
  readyHolds: 0,
  waitingHolds: 0,
  avgRating: null,
  reviewCount: 0,
  loanCount: 0,
  available: 1,
};

function configureSenderMocks(covers = [senderBook], sendResult = true) {
  const { db } = createDb({ name: null, email: "suraj@ktps.org" });
  vi.mocked(getLibrarySettings).mockResolvedValue(senderLibrary);
  vi.mocked(searchBooks).mockResolvedValue(covers);
  vi.mocked(sendEmail).mockResolvedValue(sendResult);
  return db;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("APP_URL", "https://library.ktps.org");
  vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const base: InvitationEmailData = {
  libraryName: "KTPS Library",
  inviterName: "Suraj Mehta",
  role: "member",
  invitedAt: new Date("2026-12-21T10:00:00Z"),
  expiresAt: new Date("2026-12-28T10:00:00Z"),
  joinUrl: "https://library.ktps.org/login",
  covers: [
    { title: "Pride and Prejudice", author: "Jane Austen", coverUrl: "https://covers.example/p.png" },
    { title: "Shriman Yogi", author: "R. K. Narayan", coverUrl: "https://covers.example/s.png" },
  ],
  recipientEmail: "asha.rao@example.com",
};

describe("buildInvitationEmail", () => {
  it("names library, inviter, role and expiry in subject, preview and text", () => {
    const m = buildInvitationEmail(base);
    expect(m.subject).toContain("KTPS Library");
    expect(m.subject).toContain("Member");
    expect(m.preview).toContain("Suraj Mehta");
    expect(m.preview).toContain("Dec 28, 2026, 10:00 AM UTC");
    expect(m.text).toContain("Accept by: Dec 28, 2026, 10:00 AM UTC");
    expect(m.html).toContain("Dec 28, 2026, 10:00 AM UTC");
    expect(m.text).toContain("https://library.ktps.org/login");
  });

  it("renders the welcome panel text and dynamic covers in html", () => {
    const m = buildInvitationEmail(base);
    expect(m.html).toContain("Your library, beautifully organised.");
    expect(m.html).toContain("Borrow, return, renew and waitlists, with due dates");
    expect(m.html).toContain("https://covers.example/p.png");
    expect(m.html).toContain('alt="Cover of Pride and Prejudice"');
    expect(m.html).toContain("Suraj Mehta");
  });

  it("shows exact expiry date, time and timezone without recomputing the deadline", () => {
    const m = buildInvitationEmail({ ...base, expiresAt: new Date("2027-01-15T10:00:00Z") });
    const deadline = "Jan 15, 2027, 10:00 AM UTC";
    expect(m.preview).toContain(deadline);
    expect(m.text).toContain(`Accept by: ${deadline}`);
    expect(m.text).toContain(`expires on ${deadline}`);
    expect(m.html).toContain(deadline);
    expect(m.text).not.toContain("28 Dec 2026");
  });

  it("falls back when library and inviter are missing", () => {
    const m = buildInvitationEmail({ ...base, libraryName: "", inviterName: "", covers: [] });
    expect(m.subject).not.toContain("join  as");
    expect(m.subject).not.toContain("undefined");
    expect(m.text).toContain("Invited by: a library admin");
    expect(m.text).toContain("Library: the library");
    expect(m.html).not.toContain("<img");
  });
});

describe("sendInvitationEmail", () => {
  it("loads invitation details and sends both email formats", async () => {
    const db = configureSenderMocks();

    await expect(sendInvitationEmail(db, invitation)).resolves.toBe(true);
    expect(searchBooks).toHaveBeenCalledWith({ sort: "popular", limit: 12 });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: invitation.email,
        subject: expect.stringContaining("KTPS Library"),
        text: expect.stringContaining("Invited by: suraj@ktps.org"),
        html: expect.stringContaining("https://covers.example/p.png"),
      }),
    );
    expect(vi.mocked(sendEmail).mock.calls[0]?.[0].text).toContain("https://library.ktps.org/login");
    const html = vi.mocked(sendEmail).mock.calls[0]?.[0].html ?? "";
    expect(html.match(/<img /g)).toHaveLength(1);
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(4);
  });

  it("does not send when neither public URL is configured", async () => {
    delete process.env.APP_URL;
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL;
    const db = configureSenderMocks();
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(sendInvitationEmail(db, invitation)).resolves.toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledWith(
      "Invitation email skipped: APP_URL or VERCEL_PROJECT_PRODUCTION_URL must be an absolute URL",
    );
  });

  it("does not send when APP_URL is relative", async () => {
    vi.stubEnv("APP_URL", "/library");
    const db = configureSenderMocks();

    await expect(sendInvitationEmail(db, invitation)).resolves.toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("uses Vercel production URL when APP_URL is absent", async () => {
    delete process.env.APP_URL;
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "folio.example.org");
    const db = configureSenderMocks();

    await expect(sendInvitationEmail(db, invitation)).resolves.toBe(true);
    const message = vi.mocked(sendEmail).mock.calls[0]?.[0];
    expect(message?.text).toContain("https://folio.example.org/login");
    expect(message?.html).toContain('href="https://folio.example.org/login"');
  });

  it("sends no broken cover images when sender finds no covers", async () => {
    const db = configureSenderMocks([]);

    await expect(sendInvitationEmail(db, invitation)).resolves.toBe(true);
    const html = vi.mocked(sendEmail).mock.calls[0]?.[0].html ?? "";
    expect(html).not.toContain("<img");
    expect(html.match(/aria-hidden="true"/g)).toHaveLength(5);
  });

  it("returns false when the email transport declines delivery", async () => {
    const db = configureSenderMocks([senderBook], false);

    await expect(sendInvitationEmail(db, invitation)).resolves.toBe(false);
  });

  it("logs data-loading errors and returns false", async () => {
    const { db, limit } = createDb(null);
    limit.mockRejectedValueOnce(new Error("database unavailable"));
    const logError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(sendInvitationEmail(db, invitation)).resolves.toBe(false);
    expect(logError).toHaveBeenCalledWith("Invitation email failed", expect.any(Error));
    expect(sendEmail).not.toHaveBeenCalled();
  });
});
