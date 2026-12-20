import { describe, expect, it } from "vitest";
import { assertDemoOnly, productionConfig } from "@/lib/mode";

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
