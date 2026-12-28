/**
 * Writes the "machines in code" section of docs/state-machines.md from server/domain/statemachine.ts.
 *   pnpm exec tsx scripts/gen-state-machines-doc.ts          rewrite the section
 *   pnpm exec tsx scripts/gen-state-machines-doc.ts --check  exit 1 if the doc is behind the code (a unit test runs this too)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { renderStateMachinesSection, STATE_DOC, spliceSection } from "../server/domain/stateMachinesDoc";

const doc = readFileSync(STATE_DOC, "utf8");
const next = spliceSection(doc, renderStateMachinesSection());
if (process.argv.includes("--check")) { if (next !== doc) { console.error("docs/state-machines.md is behind statemachine.ts"); process.exit(1); } console.log("up to date"); }
else { writeFileSync(STATE_DOC, next); console.log(next === doc ? "unchanged" : "updated"); }
