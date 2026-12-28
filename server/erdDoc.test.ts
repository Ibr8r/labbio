import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** R5-5: docs/ERD.md describes every table in drizzle/schema.ts (its generated section is rewritten by the script). */
describe("docs/ERD.md", () => {
  it("covers every table in the schema (run scripts/gen-erd-appendix.ts after a schema change)", () => {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    const out = execFileSync(path.join(root, "node_modules/.bin/tsx"), ["scripts/gen-erd-appendix.ts", "--check"], { cwd: root, encoding: "utf8" });
    expect(out).toContain("up to date");
  }, 60_000);
});
