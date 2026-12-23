import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertDemoOnly } from "@/lib/mode";
import { createTestDb } from "./helpers/db";

const allowedImporters = [
  "scripts/db-setup.ts",
  "src/app/(app)/members/page.tsx",
  "src/app/(app)/settings/settings-forms.tsx",
  "src/app/api/cron/daily/route.ts",
  "src/app/login/login-card.tsx",
  "src/auth.ts",
].sort();

function source(file: string) {
  return fs.readFileSync(path.join(process.cwd(), file), "utf8");
}

function listTypeScriptFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listTypeScriptFiles(full);
    if (!/\.(ts|tsx)$/.test(entry.name)) return [];
    return [path.relative(process.cwd(), full).replaceAll("\\", "/")];
  });
}

function importsDemo(file: string) {
  const text = source(file);
  const demoDir = path.resolve(process.cwd(), "src/demo");
  const importer = path.join(process.cwd(), file);
  const specifiers = [...text.matchAll(/(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)(["'])([^"']+)\1/g)];

  return specifiers.some(([, , specifier]) => {
    const target = specifier.startsWith("@/")
      ? path.join(process.cwd(), "src", specifier.slice(2))
      : specifier.startsWith(".")
        ? path.resolve(path.dirname(importer), specifier)
        : null;
    return target === demoDir || Boolean(target?.startsWith(`${demoDir}${path.sep}`));
  });
}

describe("demo code isolation", () => {
  it("seeds row timestamps from a fixed base time", async () => {
    const db = await createTestDb();
    const { seedDemo } = await import("@/demo/seed");
    const baseTime = Date.UTC(2026, 11, 21);
    const day = 24 * 60 * 60 * 1000;

    await seedDemo(db);

    const library = await db.query.libraries.findFirst();
    const seededUsers = await db.query.users.findMany({ columns: { createdAt: true } });
    const seededCopies = await db.query.copies.findMany({ columns: { acquiredAt: true, createdAt: true } });
    const seededNotifications = await db.query.notifications.findMany({ columns: { createdAt: true } });

    expect(library?.createdAt).toEqual(new Date(baseTime - 400 * day));
    expect(seededUsers.every(({ createdAt }) => createdAt.getTime() === baseTime)).toBe(true);
    expect(seededCopies.every(({ acquiredAt, createdAt }) => acquiredAt.getTime() === createdAt.getTime())).toBe(true);
    expect(seededNotifications.length).toBeGreaterThan(0);
    expect(seededNotifications.every(({ createdAt }) => createdAt.getTime() === baseTime)).toBe(true);
  });

  it("assertDemoOnly refuses production mode", () => {
    expect(() => assertDemoOnly("demoSeed", "production")).toThrow(
      '"demoSeed" is only available in demo mode',
    );
  });

  it("keeps demo imports out of production business logic", () => {
    const offenders = listTypeScriptFiles(path.join(process.cwd(), "src/lib"))
      .filter((file) => file !== "src/lib/mode.ts" && importsDemo(file));

    expect(offenders).toEqual([]);
  });

  it("allows demo imports only from the six explicit gated call sites", () => {
    const importers = [
      ...listTypeScriptFiles(path.join(process.cwd(), "src")),
      ...listTypeScriptFiles(path.join(process.cwd(), "scripts")),
    ]
      .filter((file) => !file.startsWith("src/demo/") && importsDemo(file))
      .sort();

    expect(importers).toEqual(allowedImporters);
  });

  it.each([
    ["src/auth.ts", /providers:\s*isDemoMode\s*\?/],
    ["scripts/db-setup.ts", /if\s*\(!isDemoMode\)[\s\S]*?throw[\s\S]*?seedDemo\(/],
    ["src/app/api/cron/daily/route.ts", /if\s*\(isDemoMode[\s\S]*?resetDemoData\(/],
    ["src/app/login/login-card.tsx", /isDemoMode\s*\?/],
    ["src/app/(app)/members/page.tsx", /isDemoMode\s*&&\s*isAdmin\s*&&\s*<AddPersonDialog/],
    ["src/app/(app)/settings/settings-forms.tsx", /isDemoMode\s*&&\s*<ResetDemoButton/],
  ])("guards %s demo import with isDemoMode", (file, guard) => {
    expect(source(file)).toMatch(guard);
  });
});
