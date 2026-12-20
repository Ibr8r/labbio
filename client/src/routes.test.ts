// Every in-app path written in the client (links, navigate calls, menu entries, redirects) must
// match a route in App.tsx. This catches links such as "/requests" that should be "/company/requests",
// which otherwise only show up as a "page not found" view after a click.
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(import.meta.dirname);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.(tsx?|ts)$/.test(name) && !/\.test\.ts$/.test(name) ? [full] : [];
  });
}

const app = readFileSync(path.join(SRC, "App.tsx"), "utf8");
const routes = [...app.matchAll(/<Route path="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((p) => !p.includes("*"))
  .map((p) => new RegExp(`^${p.replace(/\/$/, "").replace(/:[A-Za-z]+/g, "[^/]+") || ""}/?$`));

// Places a path is written: href="/x", href={`/x/${id}`}, navigate("/x"), setLocation("/x"),
// <Redirect to="/x" />, and menu entries { to: "/x" } / { href: "/x" }.
const USES = [
  /\bhref=\{?\s*["'`](\/[^"'`]*)["'`]/g,
  /\b(?:navigate|setLocation)\(\s*["'`](\/[^"'`]*)["'`]/g,
  /<Redirect\s+to=\{?\s*["'`](\/[^"'`]*)["'`]/g,
  /\b(?:to|href):\s*["'`](\/[^"'`]*)["'`]/g,
  /\b\w*[Hh]ref\(\s*["'`](\/[^"'`]*)["'`]/g, // helpers such as orgHref("/company/settings", id)
];
const NOT_PAGES = /^\/(api|manus-storage|storage|assets|uploads)\b/;

function normalise(raw: string): string {
  const p = raw
    .replace(/\$\{[^}]*\}/g, "x") // template parts become a segment
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  return p || "/";
}

describe("client links", () => {
  it("every in-app path matches a route", () => {
    const bad: string[] = [];
    for (const file of files(SRC)) {
      if (file.endsWith("ComponentShowcase.tsx")) continue; // template demo page, not routed
      const text = readFileSync(file, "utf8");
      for (const re of USES) {
        for (const m of text.matchAll(re)) {
          const raw = m[1];
          if (NOT_PAGES.test(raw) || raw.startsWith("//")) continue;
          const p = normalise(raw);
          // a path that is only a template part (e.g. `${base}`) is built at run time
          if (p === "/x" || p === "x") continue;
          if (routes.some((r) => r.test(p))) continue;
          bad.push(`${path.relative(SRC, file)}: ${raw}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});
