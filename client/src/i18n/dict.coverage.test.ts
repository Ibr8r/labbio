/**
 * Every dictionary key the interface uses must have Arabic and English text,
 * and both languages must hold the same keys. Fails with the list of keys to add to dict.ts.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dict } from "./dict";

const SRC = path.resolve(__dirname, "..");
const files: string[] = [];
(function walk(d: string) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)) files.push(p);
  }
})(SRC);

function usedKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    // t("a.b"), tr("a.b"): only dotted keys, the dictionary's style
    for (const m of src.matchAll(/\bt\(\s*["']([a-z][\w-]*(?:\.[\w-]+)+)["']\s*\)/g)) if (!keys.has(m[1])) keys.set(m[1], path.relative(SRC, f));
  }
  return keys;
}

describe("dictionary", () => {
  it("has every key the interface uses, in Arabic and English", () => {
    const missing: string[] = [];
    for (const [k, file] of usedKeys()) {
      if (!dict.ar.has(k)) missing.push(`ar ${k} (${file})`);
      if (!dict.en.has(k)) missing.push(`en ${k} (${file})`);
    }
    expect(missing).toEqual([]);
  });

  it("holds the same keys in both languages", () => {
    const onlyAr = [...dict.ar.keys()].filter((k) => !dict.en.has(k));
    const onlyEn = [...dict.en.keys()].filter((k) => !dict.ar.has(k));
    expect({ onlyAr, onlyEn }).toEqual({ onlyAr: [], onlyEn: [] });
  });

  it("has no empty text", () => {
    const empty = [...dict.ar.entries(), ...dict.en.entries()].filter(([, v]) => !String(v).trim()).map(([k]) => k);
    expect(empty).toEqual([]);
  });
});
