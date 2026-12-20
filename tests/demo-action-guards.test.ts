import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/client", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/session", () => ({ authorize: vi.fn(), ActionError: class ActionError extends Error {} }));
vi.mock("@/lib/mode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/mode")>();
  return { ...actual, MODE: "production" };
});

import { addPerson } from "@/demo/person";
import { resetDemoData } from "@/demo/reset";
import { getDb } from "@/lib/db/client";
import { authorize } from "@/lib/session";

describe("demo-only action guards", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects addPerson in production before authorization or database access", async () => {
    await expect(addPerson({} as never, { email: "reader@example.com", name: "Reader", role: "member" })).rejects.toThrow(
      '"addPerson" is only available in demo mode',
    );
    expect(authorize).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });

  it("rejects resetDemoData in production before authorization or database access", async () => {
    await expect(resetDemoData({} as never)).rejects.toThrow('"resetDemoData" is only available in demo mode');
    expect(authorize).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
  });
});
