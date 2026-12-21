import { eq } from "drizzle-orm";
import { translatorFor } from "@/i18n";
import { getLibrarySettings } from "@/lib/settings";
import { searchBooks } from "@/lib/library";
import { sendEmail } from "@/lib/email";
import type { DB } from "@/lib/db/client";
import { users, type Invitation, type Role } from "@/lib/db/schema";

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

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });

const capitalise = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

const isAbsoluteHttpUrl = (value: string) => {
  try {
    const url = new URL(value);
    return Boolean(url.host) && (url.protocol === "http:" || url.protocol === "https:");
  } catch {
    return false;
  }
};

export function buildInvitationEmail(data: InvitationEmailData) {
  const t = translatorFor("en");
  const library = data.libraryName || "the library";
  const inviter = data.inviterName || "a library admin";
  const role = capitalise(t.tk(`roles.${data.role}`));
  const expiryDate = new Intl.DateTimeFormat(t.tag, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(data.expiresAt);
  const invitedDate = t.date(data.invitedAt, "medium");
  const recipientLocalPart = data.recipientEmail.split("@")[0] || "there";
  const greetingName = capitalise(recipientLocalPart);
  const subject = t.tk("invitations.emailSubject", { library, role });
  const preview = t.tk("invitations.emailPreview", { inviter, library, date: expiryDate });
  const greeting = t.tk("invitations.emailGreeting", { name: greetingName });
  const intro = t.tk("invitations.emailIntro", { inviter, library, role });
  const joinLabel = t.tk("invitations.emailJoin");
  const joinNote = t.tk("invitations.emailJoinNote");
  const expiryNote = t.tk("invitations.emailExpiryNote", { date: expiryDate });
  const footer = t.tk("invitations.emailFooter", { library });
  const facts = [
    [t.tk("invitations.emailFactsLibrary"), library],
    [t.tk("invitations.emailFactsRole"), role],
    [t.tk("invitations.emailFactsInviter"), inviter],
    [t.tk("invitations.emailFactsInvited"), invitedDate],
    [t.tk("invitations.emailFactsExpiry"), expiryDate],
  ];
  const featureKeys = [
    "login.feature1",
    "login.feature2",
    "login.feature3",
    "login.feature4",
    "login.feature5",
  ];
  const features = featureKeys.map((key) => t.tk(key));
  const headline = t.tk("login.headline");
  const welcomeIntro = t.tk("login.intro");
  const covers = data.covers.filter((cover) => cover.coverUrl).slice(0, 5);
  const coverCells = covers.map(
    (cover) => `<td style="padding:0 6px 0 0;vertical-align:top"><img src="${escapeHtml(cover.coverUrl)}" alt="${escapeHtml(t.tk("books.coverOf", { title: cover.title }))}" width="82" style="display:block;width:82px;height:auto;max-height:124px;object-fit:cover;border-radius:4px"><div style="padding-top:6px;color:#40534a;font-size:12px;line-height:1.4">${escapeHtml(cover.title)}<br>${escapeHtml(cover.author)}</div></td>`,
  );
  while (coverCells.length < 5) {
    coverCells.push(
      '<td style="padding:0 6px 0 0;vertical-align:top"><div aria-hidden="true" style="width:82px;height:124px;border-radius:4px;background-color:#dfe6df;border:1px solid #cbd6cc"></div></td>',
    );
  }
  const factsHtml = facts
    .map(
      ([label, value]) => `<tr><th align="left" style="padding:8px 12px 8px 0;color:#58665d;font-size:14px;font-weight:400">${escapeHtml(label)}</th><td style="padding:8px 0;color:#17251e;font-size:14px;font-weight:600">${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  const featuresHtml = features
    .map(
      (feature) => `<tr><td style="padding:0 0 8px;color:#f5f2e7;color:oklch(0.95 0.02 85);font-size:14px;line-height:1.5">&#8226;&nbsp; ${escapeHtml(feature)}</td></tr>`,
    )
    .join("");
  const joinUrl = escapeHtml(data.joinUrl);

  const text = [
    greeting,
    "",
    intro,
    "",
    ...facts.map(([label, value]) => `${label}: ${value}`),
    "",
    ...(data.joinUrl ? [`${joinLabel}: ${data.joinUrl}`] : []),
    joinNote,
    expiryNote,
    "",
    headline,
    welcomeIntro,
    ...features,
    "",
    footer,
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background-color:#f3f1e9;color:#17251e;font-family:Arial,Helvetica,sans-serif">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preview)}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">
      <tr><td align="center">
        <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;border-collapse:collapse;background-color:#ffffff">
          <tr><td style="padding:28px 32px;background-color:#173f34;background-color:oklch(0.3 0.06 162);color:#f5f2e7;color:oklch(0.95 0.02 85);font-size:20px;font-weight:700">${escapeHtml(library)}</td></tr>
          <tr><td style="padding:32px">
            <p style="margin:0 0 16px;font-size:18px;font-weight:700">${escapeHtml(greeting)}</p>
            <p style="margin:0 0 24px;color:#40534a;font-size:16px;line-height:1.6">${escapeHtml(intro)}</p>
            <table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;margin:0 0 24px;border-collapse:collapse">${factsHtml}</table>
            ${data.joinUrl ? `<p style="margin:0 0 18px"><a href="${joinUrl}" style="display:inline-block;padding:13px 20px;border-radius:4px;background-color:#173f34;background-color:oklch(0.3 0.06 162);color:#f5f2e7;color:oklch(0.95 0.02 85);font-size:15px;font-weight:700;text-decoration:none">${escapeHtml(joinLabel)}</a></p>` : ""}
            <p style="margin:0 0 10px;color:#40534a;font-size:14px;line-height:1.6">${escapeHtml(joinNote)}</p>
            <p style="margin:0 0 28px;color:#58665d;font-size:14px;line-height:1.6">${escapeHtml(expiryNote)}</p>
          </td></tr>
          <tr><td style="padding:28px 32px;background-color:#173f34;background-color:oklch(0.3 0.06 162);color:#f5f2e7;color:oklch(0.95 0.02 85)">
            <h1 style="margin:0 0 12px;font-size:28px;line-height:1.15">${escapeHtml(headline)}</h1>
            <p style="margin:0 0 18px;color:#d8e1d7;font-size:15px;line-height:1.6">${escapeHtml(welcomeIntro)}</p>
            <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 22px;border-collapse:collapse">${featuresHtml}</table>
            <table role="presentation" cellspacing="0" cellpadding="0" style="border-collapse:collapse"><tr>${coverCells.join("")}</tr></table>
          </td></tr>
          <tr><td style="padding:20px 32px;color:#58665d;font-size:12px;line-height:1.6">${escapeHtml(footer)}</td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;

  return { subject, preview, text, html };
}

export async function sendInvitationEmail(db: DB, invite: Invitation): Promise<boolean> {
  try {
    const appUrl = process.env.APP_URL?.trim();
    const productionUrl = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
    const baseUrl = (appUrl || (productionUrl ? `https://${productionUrl}` : "")).replace(/\/+$/, "");
    if (!isAbsoluteHttpUrl(baseUrl)) {
      console.error("Invitation email skipped: APP_URL or VERCEL_PROJECT_PRODUCTION_URL must be an absolute URL");
      return false;
    }

    const [inviter] = await db
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, invite.createdBy))
      .limit(1);
    const library = await getLibrarySettings(db);
    const books = await searchBooks({ sort: "popular", limit: 12 });
    const message = buildInvitationEmail({
      libraryName: library?.name ?? "",
      inviterName: inviter?.name?.trim() || inviter?.email || "",
      role: invite.role,
      invitedAt: invite.createdAt,
      expiresAt: invite.expiresAt,
      joinUrl: `${baseUrl}/login`,
      covers: books
        .filter((book) => book.coverUrl)
        .slice(0, 5)
        .map((book) => ({ title: book.title, author: book.author, coverUrl: book.coverUrl! })),
      recipientEmail: invite.email,
    });
    return await sendEmail({ to: invite.email, ...message });
  } catch (error) {
    console.error("Invitation email failed", error);
    return false;
  }
}
