import { readFile, stat } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("single-library tenancy removal", () => {
  test("tenancy exports and switching actions are removed", async () => {
    const tenancyExists = await stat("src/lib/tenancy.ts").then(() => true).catch(() => false);
    const tenancy = tenancyExists ? await readFile("src/lib/tenancy.ts", "utf8") : "";
    const libraryActions = await readFile("src/lib/actions/library.ts", "utf8");

    expect(tenancyExists).toBe(false);
    expect(tenancy).not.toContain("LIBRARY_COOKIE");
    expect(libraryActions).not.toMatch(/export\s+(?:async\s+)?function\s+(?:switchLibrary|createLibrary)\b/);
  });
});
