/**
 * Text people read must not name internal API routes or code names (for example "org.myApprovals" or
 * "saveSettings"): these notes were written for developers and confused customers. Checks the Arabic
 * text of every L("ar", "en") call in the interface; fails with the file and the word to reword.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "..");
const files: string[] = [];
(function walk(d: string) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f)) files.push(p);
  }
})(SRC);

const CALL = /\bL\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"/g;
// a route ("admin.users", "messaging.send"), a camelCase code name ("saveSettings", "orgId") or the word "واجهة X"
const CODE = /\b[a-z]{3,}\.[a-z][A-Za-z]{2,}\b|\b[a-z]+[A-Z][A-Za-z]+\b|واجهة [A-Za-z]/;
const ALLOWED = /@|\.(com|ae|pdf|csv|png|jpg|xlsx)\b|LabiBid|iPhone|WhatsApp|eSignature/g;

describe("interface wording", () => {
  it("names no internal API routes or code names", () => {
    const bad: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(CALL)) {
        const ar = m[1].replace(ALLOWED, "");
        const hit = ar.match(CODE);
        if (hit) bad.push(`${path.relative(SRC, f)}: "${hit[0]}"`);
      }
    }
    expect(bad).toEqual([]);
  });
});
