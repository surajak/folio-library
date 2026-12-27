import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  signIn: vi.fn(),
  signOut: vi.fn(),
  mode: { isProduction: true },
}));

vi.mock("@/auth", () => ({ signIn: mocks.signIn, signOut: mocks.signOut }));
vi.mock("@/lib/mode", () => mocks.mode);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode.isProduction = true;
});

describe("switchAccountAction", () => {
  it("signs out and starts Google sign-in with the account chooser", async () => {
    const { switchAccountAction } = await import("@/lib/actions/auth");
    await switchAccountAction();

    expect(mocks.signOut).toHaveBeenCalledWith({ redirect: false });
    expect(mocks.signIn).toHaveBeenCalledWith(
      "google",
      { redirectTo: "/dashboard" },
      { prompt: "select_account" },
    );
  });

  it("falls back to the login page in demo mode", async () => {
    mocks.mode.isProduction = false;
    const { switchAccountAction } = await import("@/lib/actions/auth");
    await switchAccountAction();

    expect(mocks.signOut).toHaveBeenCalledWith({ redirectTo: "/login" });
    expect(mocks.signIn).not.toHaveBeenCalled();
  });
});
