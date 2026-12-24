import { describe, expect, it } from "vitest";
import { fingerprintOf, ignoredClientError, scrub } from "./monitoring";

describe("error monitoring helpers", () => {
  it("removes emails, phone numbers and ids", () => {
    const out = scrub("User sara@example.com called +971 50 123 4567 about 01MA93M6T3AGR54JVK4A6SGGWK");
    expect(out).not.toMatch(/sara|4567|01MA93/);
    expect(out).toContain("<email>");
  });
  it("groups the same error with different values", () => {
    const a = fingerprintOf({ source: "server", kind: "trpc", procedure: "request.get", message: 'Row 12 failed for "abc"', stack: "Error\n    at load (/app/dist/index.js:10:5)" });
    const b = fingerprintOf({ source: "server", kind: "trpc", procedure: "request.get", message: 'Row 99 failed for "xyz"', stack: "Error\n    at load (/app/dist/index.js:10:9)" });
    const c = fingerprintOf({ source: "server", kind: "trpc", procedure: "quote.get", message: 'Row 12 failed for "abc"', stack: "Error\n    at load (/app/dist/index.js:10:5)" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
  it("skips noise that is not ours", () => {
    expect(ignoredClientError("Script error.")).toBe(true);
    expect(ignoredClientError("ResizeObserver loop completed with undelivered notifications.")).toBe(true);
    expect(ignoredClientError("x is undefined", "at f (chrome-extension://abc/content.js:1:1)")).toBe(true);
    expect(ignoredClientError("Cannot read properties of undefined (reading 'map')")).toBe(false);
  });
});

import { isStaleVersionError } from "./monitoring";
describe("old version after a deploy", () => {
  it("is one row, whatever file was missing", () => {
    const a = fingerprintOf({ source: "client", kind: "chunk", message: "Failed to fetch dynamically imported module: https://x/assets/Home-AbC123.js" });
    const b = fingerprintOf({ source: "client", kind: "chunk", message: "Failed to fetch dynamically imported module: https://x/assets/Admin-Zz99.js" });
    expect(a).toBe(b);
    expect(isStaleVersionError("ENOENT: no such file or directory, stat '/app/dist/public/assets/x.js'")).toBe(true);
    expect(isStaleVersionError("Cannot read properties of undefined")).toBe(false);
  });
});
