import { afterEach, describe, expect, it, vi } from "vitest";
import { assertDemoOnly, productionConfig, resolveMode } from "@/lib/mode";

const full = {
  DATABASE_URL: "postgres://db", AUTH_SECRET: "secret", CRON_SECRET: "cron",
  LIBRARY_NAME: "Main Library", LIBRARY_CODE: "MAIN",
  INITIAL_ADMIN_EMAIL: "admin@example.com",
  AUTH_GOOGLE_ID: "id", AUTH_GOOGLE_SECRET: "secret",
};
const keys = ["DATABASE_URL", "AUTH_SECRET", "CRON_SECRET", "LIBRARY_NAME", "LIBRARY_CODE", "INITIAL_ADMIN_EMAIL", "AUTH_GOOGLE_ID", "AUTH_GOOGLE_SECRET"] as const;

describe("mode and configuration", () => {
  it("defaults to demo and allows demo-only actions", () => {
    expect(productionConfig({ ...full, FOLIO_MODE: undefined })).toBeDefined();
    expect(() => assertDemoOnly("addPerson", "demo")).not.toThrow();
  });
  it("names every missing production variable", () => {
    for (const key of keys) {
      const env = { ...full }; delete env[key];
      expect(() => productionConfig({ ...env, FOLIO_MODE: "production" })).toThrow(key);
    }
  });
  it("throws for demo-only actions in production", () => {
    expect(() => assertDemoOnly("resetDemoData", "production")).toThrow("resetDemoData");
  });
});

describe("resolveMode", () => {
  it("accepts only the exact strings demo and production", () => {
    expect(resolveMode({})).toBe("demo");
    expect(resolveMode({ FOLIO_MODE: "demo" })).toBe("demo");
    expect(resolveMode({ FOLIO_MODE: "production" })).toBe("production");
  });

  it("rejects every other value, including case and whitespace variants", () => {
    for (const bad of ["", "Production", "PRODUCTION", "prod", "true", "false", " demo", "demo ", "Demo", "0", "1"]) {
      expect(() => resolveMode({ FOLIO_MODE: bad })).toThrow(/Invalid FOLIO_MODE/);
    }
  });

  it("defaults to demo only when unset and off Vercel", () => {
    expect(resolveMode({ FOLIO_MODE: undefined })).toBe("demo");
    expect(resolveMode({})).toBe("demo");
  });

  it("refuses an unset mode on Vercel", () => {
    expect(() => resolveMode({ VERCEL: "1" })).toThrow(/Vercel/);
    expect(() => resolveMode({ VERCEL: "1", FOLIO_MODE: undefined })).toThrow(/Vercel/);
  });

  it("requires an explicit production mode on Vercel", () => {
    expect(resolveMode({ VERCEL: "1", FOLIO_MODE: "production" })).toBe("production");
    expect(() => resolveMode({ VERCEL: "1", FOLIO_MODE: "demo" })).toThrow(/Vercel/);
    expect(() => resolveMode({ VERCEL: "1", FOLIO_MODE: "prod" })).toThrow(/Invalid FOLIO_MODE/);
  });
});

describe("mode fails before any database work", () => {
  afterEach(() => {
    delete process.env.FOLIO_MODE;
    delete process.env.VERCEL;
    vi.resetModules();
  });

  it("throws at import time on an invalid value", async () => {
    vi.resetModules();
    process.env.FOLIO_MODE = "Production";
    await expect(import("@/lib/mode")).rejects.toThrow(/Invalid FOLIO_MODE/);
  });

  it("throws at import time on Vercel without an explicit production mode", async () => {
    vi.resetModules();
    process.env.VERCEL = "1";
    await expect(import("@/lib/mode")).rejects.toThrow(/Vercel/);
  });

  it("imports cleanly for local demo and for production", async () => {
    vi.resetModules();
    await expect(import("@/lib/mode")).resolves.toMatchObject({ MODE: "demo", isDemoMode: true });
    vi.resetModules();
    process.env.FOLIO_MODE = "production";
    await expect(import("@/lib/mode")).resolves.toMatchObject({ MODE: "production", isProduction: true });
  });
});

describe("production cannot reach demo operations", () => {
  it("refuses every demo entry point in production mode", () => {
    for (const feature of ["demoSeed", "resetDemoData", "addPerson", "demoLogin"]) {
      expect(() => assertDemoOnly(feature, "production")).toThrow(feature);
    }
  });

  it("allows the same entry points in demo mode", () => {
    for (const feature of ["demoSeed", "resetDemoData", "addPerson", "demoLogin"]) {
      expect(() => assertDemoOnly(feature, "demo")).not.toThrow();
    }
  });
});
