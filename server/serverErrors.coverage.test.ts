/**
 * Every message the server can show a user must have Arabic text in shared/serverErrors.ts.
 * This scans the server source for error messages (badRequest, forbidden, notFound, conflict, tooMany,
 * new TRPCError({ message }), BoqParseError, TransitionError, auction bid checks, duplicate-company checks)
 * and fails with the list of messages that have none. Add the Arabic there when this fails.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { serverErrorAr, SERVER_ERRORS_AR } from "../shared/serverErrors";

const ROOT = path.resolve(__dirname);
const files: string[] = [];
(function walk(d: string) {
  for (const f of fs.readdirSync(d)) {
    const p = path.join(d, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (f.endsWith(".ts") && !f.endsWith(".test.ts")) files.push(p);
  }
})(ROOT);

/** Text between the opening bracket at i and its matching closing bracket (strings skipped). */
function argOf(src: string, i: number): string {
  let depth = 1;
  let j = i;
  for (; j < src.length && depth; j++) {
    const c = src[j];
    if (c === '"' || c === "'" || c === "`") {
      const q = c;
      j++;
      while (j < src.length && src[j] !== q) {
        if (src[j] === "\\") j++;
        j++;
      }
    } else if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") depth--;
  }
  return src.slice(i, j - 1);
}

const STR = /"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
/** Strings inside a call that are not messages (status names compared in a condition). */
const NOT_MESSAGES = new Set(["draft", "submitted", "revised", "shortlisted", "prequal", "conflict", "Resource"]);

type Found = { text: string; template: boolean; notFound: boolean; file: string };
function collect(): Found[] {
  const out: Found[] = [];
  const add = (raw: string, isTpl: boolean, notFound: boolean, file: string) => {
    if (!raw.trim() || NOT_MESSAGES.has(raw)) return;
    if (!/[A-Za-z]/.test(raw)) return; // fragments such as " : " from a nested template
    out.push({ text: raw, template: isTpl && raw.includes("${"), notFound, file: path.relative(ROOT, file) });
  };
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/\b(badRequest|forbidden|notFound|conflict|tooMany|BoqParseError|TransitionError)\(/g)) {
      const a = argOf(src, m.index! + m[0].length);
      for (const s of a.matchAll(STR)) add(s[1] ?? s[2] ?? s[3], s[3] !== undefined, m[1] === "notFound", f);
    }
    for (const m of src.matchAll(/new TRPCError\(\{/g)) {
      const a = argOf(src, m.index! + m[0].length);
      const mm = /message:\s*/.exec(a);
      if (!mm) continue;
      const first = a.slice(mm.index + mm[0].length).match(/^("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)/);
      if (first) add(first[1].slice(1, -1), first[1][0] === "`", false, f);
    }
    // JSON errors from the file routes ({ error: "..." }) and file checks
    if (/[\\/]http[\\/]/.test(f) || /[\\/]_core[\\/]/.test(f)) {
      for (const m of src.matchAll(/\berror:\s*/g)) {
        const a = src.slice(m.index! + m[0].length, m.index! + m[0].length + 300).split(/[}\n]/)[0];
        for (const s of a.matchAll(STR)) { const v = s[1] ?? s[2] ?? s[3]; if (!/^[A-Z_]+$/.test(v)) add(v, s[3] !== undefined, false, f); }
      }
    }
    // messages built as data and thrown later
    if (/domain[\\/]auction\.ts$/.test(f) || /companyProfile\.ts$/.test(f)) {
      for (const m of src.matchAll(/\b(?:message|msg):\s*("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)/g)) add(m[1].slice(1, -1), m[1][0] === "`", false, f);
    }
  }
  return out;
}

/** Messages made of other messages that are checked on their own (auction bid checks in domain/auction.ts). */
const COMPOSED = new Set(["${res.code}: ${res.message}"]);

/** A template message with sample values filled in. */
function sample(tpl: string): string {
  return tpl.replace(/\$\{([^}]*)\}/g, (_m, expr: string) => (/status|role/i.test(expr) ? "draft" : /^\s*(left|limit|wait|MAX|QA_|CONTENT|TITLE)/.test(expr) ? "3" : "Sample"));
}

describe("server error messages have Arabic text", () => {
  const found = collect();

  it("finds the server's messages", () => {
    expect(found.length).toBeGreaterThan(300);
  });

  it("every literal message has Arabic", () => {
    const missing = [...new Set(found.filter((f) => !f.template && !f.notFound && !serverErrorAr(f.text)).map((f) => `${f.file}: ${f.text}`))];
    expect(missing).toEqual([]);
  });

  it("every message with values has an Arabic pattern", () => {
    const missing = [...new Set(found.filter((f) => f.template && !f.notFound && f.text !== "${what} not found" && !COMPOSED.has(f.text)).filter((f) => !serverErrorAr(sample(f.text))).map((f) => `${f.file}: ${f.text}`))];
    expect(missing).toEqual([]);
  });

  it("every 'X not found' has an Arabic name", () => {
    const missing = [...new Set(found.filter((f) => f.notFound && !f.template).map((f) => f.text))].filter((n) => {
      const ar = serverErrorAr(`${n} not found`);
      return !ar || /[A-Za-z]/.test(ar);
    });
    expect(missing).toEqual([]);
  });

  it("Arabic text is Arabic", () => {
    const bad = Object.entries(SERVER_ERRORS_AR).filter(([, ar]) => !/[\u0600-\u06FF]/.test(ar)).map(([en]) => en);
    expect(bad).toEqual([]);
  });

  it("fills values and translates statuses", () => {
    expect(serverErrorAr("Request is draft")).toBe("الطلب حالته: مسودة");
    expect(serverErrorAr("Tender not found")).toBe("لم يُعثر على المناقصة");
    expect(serverErrorAr("Unverified companies can have up to 5 open requests at a time. Verify the company to remove this limit.")).toContain("5");
    expect(serverErrorAr('Cannot move from "draft" to "awarded" as buyer')).toBe("لا يمكن الانتقال من «مسودة» إلى «تمت ترسيته»");
    expect(serverErrorAr("BELOW_MIN_BID: Bid below minimum 100")).toBe("المزايدة أقل من الحد الأدنى 100");
    expect(serverErrorAr("Something nobody wrote")).toBeNull();
  });
});
