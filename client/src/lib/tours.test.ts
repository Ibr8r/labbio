import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TOURS, TOUR_HOME } from "./tours";

// the menu is defined in the app shell; every place a tour points at must be one of its items
const shell = readFileSync(path.resolve(import.meta.dirname, "../components/app/AppShell.tsx"), "utf8");
const menuPaths = new Set([...shell.matchAll(/\{ to: "([^"]+)"/g)].map((m) => m[1]));

describe("account tours", () => {
  it("has a tour and a home page for each account type except staff", () => {
    for (const ws of ["buyer", "provider", "company", "supplier"] as const) {
      expect(TOURS[ws]?.length).toBeGreaterThanOrEqual(4);
      expect(TOUR_HOME[ws]).toBeTruthy();
    }
    expect(TOURS.admin).toBeUndefined();
  });
  it("points only at menu items that exist, in that account's own area", () => {
    for (const [ws, steps] of Object.entries(TOURS)) {
      for (const s of steps!) {
        if (!s.anchor?.startsWith("nav:")) continue;
        const p = s.anchor.slice(4);
        expect(menuPaths.has(p), `${ws}: ${p}`).toBe(true);
        expect(p.startsWith(TOUR_HOME[ws as keyof typeof TOUR_HOME]!), `${ws}: ${p}`).toBe(true);
      }
    }
  });
  it("says every step in Arabic and English, briefly", () => {
    for (const steps of Object.values(TOURS)) for (const s of steps!) {
      for (const [title, body] of [s.ar, s.en]) { expect(title.length).toBeGreaterThan(2); expect(body.length).toBeLessThan(200); }
    }
  });
});
