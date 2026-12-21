# Invitation email with the KTPS welcome panel

Date: 2026-12-21

## Intent

Admin-created invitations are currently database-only: `createInvitationAction` writes an
invitation row and an activity entry, and the invitee is granted a role on verified Google
sign-in. No email is sent, so invitees have no way to learn about the invitation.

Add a professional invitation email sent when an invitation is created. It must clearly say
the invitation is to join the configured library as a member (or other chosen role), name the
inviter, state the acceptance deadline, and give a sign-in link. It must also reproduce the
sign-in page's welcome brand panel inside the email, with the same configured text and the same
five dynamic book covers, so a first-time reader recognises the library.

## Goals

- Send an email on invitation creation via the existing Resend transport.
- Read the library name from `libraries.name` (the configured name, e.g. "KTPS Library").
- Read the inviter from the invitation's `createdBy` user; read role and expiry from the row.
- Reproduce the welcome panel text from i18n keys: `login.headline`, `login.intro`,
  `login.feature1`–`login.feature5`, plus `books.coverOf` for cover alt text.
- Show five book covers chosen exactly as on the login page: `searchBooks({ sort: "popular",
  limit: 12 })`, filtered to rows with a cover URL, first five.
- Provide an HTML body with inline styles and a plain-text fallback.
- Keep the email a no-op when email is unconfigured or the address is undeliverable.

## Non-goals

- No new database columns and no change to the seven-day expiry or claim logic.
- No literal image file of the welcome page: that panel is CSS plus React book covers, not an
  image asset. The email renders the equivalent block in HTML so covers stay dynamic.
- No generated static banner unless requested later.
- No change to revoke or claim notifications.

## Constraints

- `sendEmail` (`src/lib/email.ts`) currently sends `text` only. Extend it with an optional
  `html` field; Resend accepts both. Keep the `emailConfigured()` and `isDeliverable()` guards.
- Email clients need inline CSS and table layout; absolute cover URLs from `books.coverUrl`.
- Copy is built from `translatorFor("en")`, matching the English-email pattern in
  `deliverPendingEmails` (`src/lib/reminders.ts`). The invitee's locale is unknown.
- Email failure must not fail the invitation: the action catches delivery errors.
- Join URL: `APP_URL` or `VERCEL_PROJECT_PRODUCTION_URL`, then `/login`.

## Approaches

1. **Dedicated `src/lib/invitation-email.ts`, extend `sendEmail` with `html`** — chosen.
   Reuses the existing provider, keeps the action small, and is unit-testable.
2. Build the message inline in `createInvitationAction` — rejected: untestable and bloats the
   server action.
3. Generate and host a static PNG banner of the welcome page — rejected: covers must change
   dynamically and a hosted asset adds infrastructure.

## Decided how

- New module exports `sendInvitationEmail(db, invitation)`; the action calls it after
  `createInvitation` and before `revalidatePath`.
- Message builder returns `{ subject, text, html, preview }`.
- HTML uses a table-based layout, brand colours from the login panel, the matching headline,
  intro and five feature lines, a facts table, a join button, and five cover `<img>` tags.
- i18n keys for invitation email text go in `en.ts`; the other locales get key stubs so the
  typed dictionary still compiles. Welcome text reuses existing `login.*` keys.
- Tests cover content, deadline, inviter, cover selection, and no-op delivery.

## Left to builder

- Exact CSS and copy wrapping.
- Test file placement and mocking strategy for email transport.
