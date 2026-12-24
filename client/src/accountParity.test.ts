import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Guard: a feature added to one account must reach its twin account. Every personal-buyer page (/app/…) has a
 * company page (/company/…), and every provider page (/provider/…) a merchant page (/supplier/…), unless listed
 * here with the reason it does not apply. A new page without its twin fails this test.
 */
const app = readFileSync(join(__dirname, "App.tsx"), "utf8");
const routes = [...app.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]);
const under = (prefix: string) => routes.filter((r) => r === prefix || r.startsWith(`${prefix}/`)).map((r) => r.slice(prefix.length) || "/");

const BUYER_ONLY: Record<string, string> = {
  "/ai": "legacy redirect to the dashboard",
  "/neighbourhood": "«حارتي» is for people at home: a company's group buying goes through its own requests",
  "/sites": "a company keeps its sites as branches (/company/branches: same details and service history)",
};
const PROVIDER_ONLY: Record<string, string> = {
  "/ai": "legacy redirect to the dashboard",
  "/sourcing": "a provider buys materials from merchants; a merchant is the one selling them",
  "/packages": "fixed-price service packages are services; a merchant sells fixed-price products from its catalog (/supplier/catalog)",
  "/neighbourhood": "a neighbourhood visit offer is built on a fixed-price service package; the merchant side of «حارتي» is a later item in docs/backlog-ar.md",
};

describe("account parity", () => {
  it("every personal page has a company page", () => {
    const company = new Set(under("/company"));
    const missing = under("/app").filter((r) => !company.has(r) && !(r in BUYER_ONLY));
    expect(missing).toEqual([]);
  });

  it("every provider page has a merchant page", () => {
    const supplier = new Set(under("/supplier"));
    const missing = under("/provider").filter((r) => !supplier.has(r) && !(r in PROVIDER_ONLY));
    expect(missing).toEqual([]);
  });

  it("company accounts are buyer companies only (a provider company is the provider account)", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(f) && !f.includes(".test.")) files.push(p);
      }
    };
    walk(__dirname);
    walk(join(__dirname, "../../server"));
    // "not a supplier" used to stand for "a company"; it also caught provider companies and mixed the accounts
    const pattern = /\.(filter|some|find|every)\(\(?\w+\)?\s*=>\s*[\w.]*type\s*!==\s*"supplier"\s*\)|\(\w+\.type\s*===\s*"supplier"\)\s*===/;
    const offenders = files.filter((f) => pattern.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
