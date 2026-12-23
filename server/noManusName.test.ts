import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CMS_PAGES } from "./seedCmsContent";

const ROOT = path.resolve(__dirname, "..");
const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : /\.(tsx?|html)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
});
// a quoted text that says Manus (identifiers, storage keys and comments are not text people see)
const VISIBLE = /(["'`])(?:(?!\1)[^\n])*\bManus\b(?:(?!\1)[^\n])*\1/;
// not rendered anywhere (kept as it came with the original template)
const UNUSED = new Set(["client/src/components/ManusDialog.tsx"]);

describe("labbio speaks as itself", () => {
  it("no page, message or title shows the name Manus", () => {
    const files = [...walk(path.join(ROOT, "client/src")), path.join(ROOT, "client/index.html"), path.join(ROOT, "shared/serverErrors.ts")];
    const hits = files.filter((f) => !UNUSED.has(path.relative(ROOT, f))).flatMap((f) =>
      fs.readFileSync(f, "utf8").split("\n").map((line, i) => ({ f: path.relative(ROOT, f), i: i + 1, line })).filter(({ line }) => {
        const code = line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");
        return VISIBLE.test(code) && !/^\s*\*/.test(line);
      }));
    // the Arabic error messages may keep an English key that names a setting, but never show it
    expect(hits.filter((h) => !(h.f === "shared/serverErrors.ts" && /MANUS_API_(KEY|URL)\)\.":/.test(h.line))).map((h) => `${h.f}:${h.i}`)).toEqual([]);
  });

  it("help and policy pages never mention Manus", () => {
    for (const p of CMS_PAGES) expect(`${p.titleAr} ${p.titleEn} ${p.bodyAr} ${p.bodyEn}`).not.toMatch(/manus/i);
  });
});
