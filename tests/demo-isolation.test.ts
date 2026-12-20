import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertDemoOnly } from "@/lib/mode";

function source(file: string) {
  return fs.readFileSync(path.join(process.cwd(), file), "utf8");
}

function importsDemo(file: string) {
  const text = source(file);
  return text.includes('from "@/demo/') ||
    text.includes("from '@/demo/") ||
    text.includes('import("@/demo/') ||
    text.includes("import('@/demo/");
}

describe("demo code isolation", () => {
  it("assertDemoOnly refuses production mode", () => {
    expect(() => assertDemoOnly("demoSeed", "production")).toThrow(
      '"demoSeed" is only available in demo mode',
    );
  });

  it("keeps demo imports out of production business logic", () => {
    expect(importsDemo("src/lib/library.ts")).toBe(false);
    expect(importsDemo("src/lib/stats.ts")).toBe(false);
    expect(importsDemo("src/lib/session.ts")).toBe(false);
  });

  it("allows demo imports only at the four gated call sites", () => {
    const allowed = [
      "src/auth.ts",
      "scripts/db-setup.ts",
      "src/app/api/cron/daily/route.ts",
      "src/app/login/login-card.tsx",
    ];
    const offenders: string[] = [];

    const scan = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scan(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const relative = path.relative(process.cwd(), full).replaceAll("\\", "/");
          if (importsDemo(relative) && !allowed.includes(relative)) offenders.push(relative);
        }
      }
    };

    scan(path.join(process.cwd(), "src"));
    scan(path.join(process.cwd(), "scripts"));

    expect(offenders).toEqual([]);
  });

  it("login card imports demo presentation code only for demo UI", () => {
    expect(source("src/app/login/login-card.tsx")).toContain('"@/demo/login"');
    expect(source("src/demo/login.tsx")).not.toContain("@/lib/db/");
  });
});
