# Invitation Email Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send a professional invitation email on invite creation, showing the configured library name, inviter, role, expiry, join link, and the sign-in page's welcome panel with dynamic book covers.

**Architecture:** Extend the existing Resend transport with optional HTML, add one focused module that builds and sends the message from invitation data, and call it from the server action after the invitation row is stored. Welcome-panel text and invitation copy come from i18n keys; the five covers come from the same popular-books query the login page uses.

**Tech Stack:** TypeScript, Next.js 16 server actions, Resend REST via `fetch`, Vitest, i18n keys in `src/i18n/messages/*.ts`.

**Spec:** `docs/superpowers/specs/2026-12-21-invitation-email-design.md`

## Global Constraints

- Use the existing `sendEmail` transport in `src/lib/email.ts`; keep `emailConfigured()` and `isDeliverable()` guards.
- Email is best-effort: delivery failure must never fail invitation creation.
- Library name comes from `libraries.name` (configured name, e.g. "KTPS Library"). Never hardcode it.
- Inviter comes from `users` row `invitations.createdBy`; role and expiry come from the invitation row.
- Welcome text reuses existing keys `login.headline`, `login.intro`, `login.feature1`–`login.feature5`, `books.coverOf`.
- Covers come from `searchBooks({ sort: "popular", limit: 12 })`, filtered to rows with a cover URL, first five.
- HTML uses inline styles and table layout; cover `<img>` sources are absolute URLs.
- English is the email locale, built with `translatorFor("en")`.
- Join URL is `APP_URL` or `https://${VERCEL_PROJECT_PRODUCTION_URL}`, then `/login`.
- No new database columns; no change to expiry duration or claim logic.

## Review Focus

1. No library settings row → email still sent with a neutral library name. Test: `invitation-email.test.ts` builder with empty library name.
2. Inviter has no name → fall back to the inviter's email, then to "a library admin". Test: builder with missing inviter name and email.
3. No books with cover URLs → five placeholders render, no broken images. Test: builder with empty `covers`.
4. Email unconfigured or placeholder domain → no network call, no throw. Test: `email.test.ts` with env unset and `example.com` recipient.
5. Resend returns 500 → `sendEmail` returns false, action still succeeds. Test: `email.test.ts` mocked fetch rejection.

---

### Task 1: HTML support in the email transport

**Files:**
- Modify: `src/lib/email.ts`
- Test: `tests/email.test.ts`

**Interfaces:**
- Consumes: existing `sendEmail({ to, subject, text })`.
- Produces: `sendEmail({ to, subject, text, html? }): Promise<boolean>`; when `html` is present it is included in the Resend JSON body.

- [ ] **Step 1: Write failing tests**

```ts
// tests/email.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "@/lib/email";

describe("sendEmail", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends html alongside text when configured", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "KTPS Library <library@ktps.org>");
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, text: async () => "" });
    vi.stubGlobal("fetch", fetchMock);

    expect(await sendEmail({ to: "reader@realmail.com", subject: "Invite", text: "plain", html: "<b>rich</b>" })).toBe(true);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ subject: "Invite", text: "plain", html: "<b>rich</b>" });
  });

  it("skips unconfigured or placeholder recipients without fetching", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await sendEmail({ to: "reader@example.com", subject: "Invite", text: "plain" })).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns false when the provider rejects", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("EMAIL_FROM", "KTPS Library <library@ktps.org>");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network")));
    expect(await sendEmail({ to: "reader@realmail.com", subject: "Invite", text: "plain" })).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests; confirm failure on the `html` assertion**

Run: `npx vitest run tests/email.test.ts`
Expected: FAIL because `html` is not in the request body.

- [ ] **Step 3: Extend `sendEmail`**

In `src/lib/email.ts`, change the parameter type to `{ to: string; subject: string; text: string; html?: string }`, add `html` to the destructuring, and build the body as `JSON.stringify({ from: process.env.EMAIL_FROM, to, subject, text, ...(html ? { html } : {}) })`. Leave all guards and error handling unchanged.

- [ ] **Step 4: Run tests; confirm pass**

Run: `npx vitest run tests/email.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/email.ts tests/email.test.ts
git commit -m "feat(email): support HTML bodies in Resend transport"
```

---

### Task 2: Invitation email copy keys

**Files:**
- Modify: `src/i18n/messages/en.ts`
- Modify: `src/i18n/messages/fr.ts`
- Modify: `src/i18n/messages/es.ts`
- Modify: `src/i18n/messages/it.ts`
- Test: `tests/i18n.test.ts`

**Interfaces:**
- Consumes: existing `login.*` and `books.coverOf` keys.
- Produces: `invitations.emailSubject`, `emailPreview`, `emailGreeting`, `emailIntro`, `emailFactsLibrary`, `emailFactsRole`, `emailFactsInviter`, `emailFactsInvited`, `emailFactsExpiry`, `emailJoin`, `emailJoinNote`, `emailExpiryNote`, `emailFooter`. All take `{library}`, `{role}`, `{inviter}`, `{name}`, `{date}` as appropriate.

- [ ] **Step 1: Write failing test**

Add to `tests/i18n.test.ts` inside the existing invitation-keys test (or a new `it`):

```ts
it("defines invitation email keys in English", () => {
  for (const key of [
    "invitations.emailSubject", "invitations.emailPreview", "invitations.emailGreeting",
    "invitations.emailIntro", "invitations.emailFactsLibrary", "invitations.emailFactsRole",
    "invitations.emailFactsInviter", "invitations.emailFactsInvited", "invitations.emailFactsExpiry",
    "invitations.emailJoin", "invitations.emailJoinNote", "invitations.emailExpiryNote",
    "invitations.emailFooter",
  ]) expect(translatorFor("en").has(key), key).toBe(true);
});
```

Use the same import style the file already uses for its translator.

- [ ] **Step 2: Run test; confirm failure**

Run: `npx vitest run tests/i18n.test.ts`
Expected: FAIL on the first missing key.

- [ ] **Step 3: Add keys to all four dictionaries**

English values (exact, for tests):

```ts
emailSubject: "You're invited to join {library} as a {role}",
emailPreview: "{inviter} invited you to join {library}. Accept by {date}.",
emailGreeting: "Hi {name},",
emailIntro: "{inviter} invited you to join {library} as a {role}.",
emailFactsLibrary: "Library",
emailFactsRole: "Role",
emailFactsInviter: "Invited by",
emailFactsInvited: "Invited on",
emailFactsExpiry: "Accept by",
emailJoin: "Sign in to join",
emailJoinNote: "Sign in with the Google account matching this email address. Your membership activates automatically.",
emailExpiryNote: "This invitation expires on {date}. If you miss the window, ask the library for a new one.",
emailFooter: "Sent by {library}. If you weren't expecting this, ignore this email — no account is created until you sign in.",
```

Add the same keys to `fr.ts`, `es.ts`, `it.ts` with localized values (English text is acceptable as an interim stub, but the keys must exist and keep the same placeholders). Place them in the existing `invitations` object next to `created`/`revoked`.

- [ ] **Step 4: Run test and typecheck; confirm pass**

Run: `npx vitest run tests/i18n.test.ts && npm run typecheck`
Expected: PASS, no missing-key type errors.

- [ ] **Step 5: Commit**

```bash
git add src/i18n/messages/en.ts src/i18n/messages/fr.ts src/i18n/messages/es.ts src/i18n/messages/it.ts tests/i18n.test.ts
git commit -m "feat(i18n): add invitation email copy keys"
```

---

### Task 3: Invitation email builder and sender

**Files:**
- Create: `src/lib/invitation-email.ts`
- Test: `tests/invitation-email.test.ts`

**Interfaces:**
- Consumes: `sendEmail` from Task 1, i18n keys from Task 2, `getLibrarySettings`, `searchBooks`, `translatorFor("en")`, types `DB`, `Invitation`, `Role`.
- Produces:

```ts
export type InvitationEmailData = {
  libraryName: string;
  inviterName: string;
  role: Role;
  invitedAt: Date;
  expiresAt: Date;
  joinUrl: string;
  covers: { title: string; author: string; coverUrl: string }[];
  recipientEmail: string;
};
export function buildInvitationEmail(data: InvitationEmailData): {
  subject: string; preview: string; text: string; html: string;
};
export async function sendInvitationEmail(db: DB, invite: Invitation): Promise<boolean>;
```

- [ ] **Step 1: Write failing tests**

```ts
// tests/invitation-email.test.ts
import { describe, expect, it } from "vitest";
import { buildInvitationEmail, type InvitationEmailData } from "@/lib/invitation-email";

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
    expect(m.text).toContain("Accept by");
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

  it("uses the exact expiry value and no recomputed seven-day window", () => {
    const m = buildInvitationEmail({ ...base, expiresAt: new Date("2027-01-15T10:00:00Z") });
    expect(m.text).toContain("15");
    expect(m.text).not.toContain("28 Dec 2026");
  });

  it("falls back when library and inviter are missing", () => {
    const m = buildInvitationEmail({ ...base, libraryName: "", inviterName: "", covers: [] });
    expect(m.subject).not.toContain("join  as");
    expect(m.subject).not.toContain("undefined");
    expect(m.html).not.toContain("<img");
  });
});
```

- [ ] **Step 2: Run tests; confirm failure**

Run: `npx vitest run tests/invitation-email.test.ts`
Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the module**

In `src/lib/invitation-email.ts`:

- Import `translatorFor` from `@/i18n`, `getLibrarySettings` from `@/lib/settings`, `searchBooks` from `@/lib/library`, `sendEmail` from `@/lib/email`, `DB` and `Invitation` types from `@/lib/db/schema` and `@/lib/db/client`.
- `buildInvitationEmail` uses `const t = translatorFor("en")`, resolves `library = data.libraryName || "the library"`, `inviter = data.inviterName || "a library admin"`, `role = t.tk("roles." + data.role)` with capitalised first letter, and a greeting name from `data.recipientEmail.split("@")[0]`.
- Format dates with `t.date(value, "medium")`. Build `subject`, `preview`, `text` from the new keys. Build `html` as a table-based message: header with library name, invitation greeting and intro, a facts table (Library / Role / Invited by / Invited on / Accept by), a join button linking `joinUrl`, the join and expiry notes, the welcome panel block (headline, intro, five feature lines from `login.*`, and `data.covers.map` cover `<img>` tags with `alt` from `books.coverOf`, skipping covers without a URL), then the footer. Use inline styles and literal brand colours from `src/app/login/page.tsx` (`oklch(0.3 0.06 162)` background, `oklch(0.95 0.02 85)` text).
- `sendInvitationEmail(db, invite)` loads inviter `{ name, email }` by `invite.createdBy`, `getLibrarySettings(db)`, and `searchBooks({ sort: "popular", limit: 12 })` filtered to `coverUrl` and sliced to five, derives `joinUrl` from `APP_URL`/`VERCEL_PROJECT_PRODUCTION_URL` plus `/login`, calls `buildInvitationEmail`, then `sendEmail({ to: invite.email, ...message })`. Return the boolean. Wrap the whole body in `try/catch`, log the error, and return `false`.

- [ ] **Step 4: Run tests; confirm pass**

Run: `npx vitest run tests/invitation-email.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/invitation-email.ts tests/invitation-email.test.ts
git commit -m "feat(email): build invitation email with welcome panel"
```

---

### Task 4: Send the email on invitation creation

**Files:**
- Modify: `src/lib/actions/invitations.ts`

**Interfaces:**
- Consumes: `sendInvitationEmail(db, invite)` from Task 3 and the `invite` returned by `createInvitation` in `src/lib/invitations.ts`.

- [ ] **Step 1: Write failing test**

No server-action test exists; use a static assertion in `tests/invitation-email.test.ts`:

```ts
it("is wired into the invitation action", async () => {
  const source = await import("node:fs").then((fs) => fs.readFileSync("src/lib/actions/invitations.ts", "utf8"));
  expect(source).toContain("sendInvitationEmail");
  expect(source.indexOf("sendInvitationEmail")).toBeGreaterThan(source.indexOf("createInvitation(db"));
});
```

- [ ] **Step 2: Run test; confirm failure**

Run: `npx vitest run tests/invitation-email.test.ts -t "wired into"`
Expected: FAIL.

- [ ] **Step 3: Wire the call**

In `createInvitationAction`, capture the returned invitation:

```ts
const invite = await createInvitation(db, { email, role: data.role, createdBy: admin.id, subjectUserId: invitee.id });
await sendInvitationEmail(db, invite);
```

Import `sendInvitationEmail` from `@/lib/invitation-email`. Do not change `run`, authorization, or the return value. The sender swallows delivery errors, so no extra `try/catch` is needed here.

- [ ] **Step 4: Run full verification**

Run: `npm test && npm run typecheck && npm run lint`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/actions/invitations.ts tests/invitation-email.test.ts
git commit -m "feat(email): send invitation email when an invite is created"
```
