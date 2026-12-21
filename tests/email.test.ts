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
