/**
 * Keeps docs/ERD.md complete: writes a generated section for every table in drizzle/schema.ts that the hand-written
 * part does not describe, plus the transaction-chain links that scripts/integrity-check.mjs proves (R5-5).
 *   pnpm exec tsx scripts/gen-erd-appendix.ts           rewrite the section
 *   pnpm exec tsx scripts/gen-erd-appendix.ts --check   exit 1 when the section is behind the schema
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getTableConfig, MySqlTable } from "drizzle-orm/mysql-core";
import * as s from "../drizzle/schema";

const DOC = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../docs/ERD.md");
const START = "<!-- generated:erd-appendix:start -->", END = "<!-- generated:erd-appendix:end -->";
const doc = readFileSync(DOC, "utf8");
const handWritten = (doc.includes(START) ? doc.slice(0, doc.indexOf(START)) + doc.slice(doc.indexOf(END) + END.length) : doc);
const described = new Set([...handWritten.matchAll(/^### `([A-Za-z_]+)`/gm)].map((m) => m[1]));

const tables = (Object.entries(s).filter(([, v]) => v instanceof MySqlTable) as [string, MySqlTable][])
  .map(([exp, t]) => ({ exp, cfg: getTableConfig(t) }))
  .filter(({ exp, cfg }) => !described.has(exp) && !described.has(cfg.name))
  .sort((a, b) => a.cfg.name.localeCompare(b.cfg.name));

const LINKS = readFileSync(path.resolve(path.dirname(DOC), "../scripts/integrity-check.mjs"), "utf8").match(/const LINKS = \[([\s\S]*?)\n\];/)![1]
  .match(/\["[a-z_]+", "[A-Za-z]+", "[a-z_]+"\]/g)!.map((x) => JSON.parse(x) as [string, string, string]);

const out = [START, "", "## Tables added since the hand-written model (generated)", "",
  `Generated from \`drizzle/schema.ts\` by \`scripts/gen-erd-appendix.ts\`: ${tables.length} table(s) the sections above do not describe yet. Column types are the database types; there are still no foreign keys.`, ""];
for (const { exp, cfg } of tables) {
  out.push(`### \`${cfg.name}\` (schema export \`${exp}\`)`, "", "| Column | Type | Nullable | Default |", "|---|---|---|---|");
  for (const c of cfg.columns) out.push(`| \`${c.name}\` | ${c.getSQLType()}${c.primary ? " PK" : ""} | ${c.notNull ? "no" : "yes"} | ${c.hasDefault ? (c.default === undefined ? "generated" : `\`${String(typeof c.default === "object" ? "sql" : c.default).slice(0, 40)}\``) : "none"} |`);
  const uniq = cfg.indexes.filter((i) => i.config.unique).map((i) => i.config.name);
  const idx = cfg.indexes.filter((i) => !i.config.unique).map((i) => i.config.name);
  if (uniq.length) out.push("", `Unique: ${uniq.map((n) => `\`${n}\``).join(", ")}.`);
  if (idx.length) out.push("", `Indexes: ${idx.map((n) => `\`${n}\``).join(", ")}.`);
  out.push("");
}
out.push("## Transaction-chain links checked on data (generated)", "",
  "These links are kept by the code (no foreign keys). `pnpm integrity:check` proves each one on a database without writing to it, together with party and paid-amount checks.", "",
  "| Child column | Parent table |", "|---|---|", ...LINKS.map(([c, col, p]) => `| \`${c}.${col}\` | \`${p}\` |`), "", END);
const section = out.join("\n");

const next = doc.includes(START) ? doc.slice(0, doc.indexOf(START)) + section + doc.slice(doc.indexOf(END) + END.length) : `${doc.trimEnd()}\n\n${section}\n`;
if (process.argv.includes("--check")) { if (next !== doc) { console.error("docs/ERD.md is behind drizzle/schema.ts"); process.exit(1); } console.log("up to date"); }
else { writeFileSync(DOC, next); console.log(`${tables.length} table(s) in the generated section; ${next === doc ? "unchanged" : "updated"}`); }
