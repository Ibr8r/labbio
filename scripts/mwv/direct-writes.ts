/**
 * MWV: writes docs/review/mwv/direct-status-writes.json, the baseline of direct status writes on tables that have a
 * state machine (server/mwv/machines.test.ts fails on any new one). Run with --write only to record a reviewed change:
 * the list may only shrink. Without --write it prints the current list.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getTableConfig, type MySqlTable } from "drizzle-orm/mysql-core";
import * as s from "../../drizzle/schema";
import { directStatusWrites } from "../../server/testkit/directWrites";

const root = process.cwd();
const inv = JSON.parse(readFileSync(join(root, "docs/review/mwv/inventory.json"), "utf8")) as { stateMachines: Array<{ table: string | null }> };
const sqlNames = new Set(inv.stateMachines.map((m) => m.table).filter(Boolean) as string[]);
const tables = Object.entries(s).filter(([, v]) => { try { return sqlNames.has(getTableConfig(v as MySqlTable).name); } catch { return false; } }).map(([k]) => k).sort();
const known = directStatusWrites(root, tables).sort();
const out = join(root, "docs/review/mwv/direct-status-writes.json");
if (process.argv.includes("--write")) {
  writeFileSync(out, JSON.stringify({ note: "Direct status writes on state-machine tables found when MWV started; each is a review item (hub-final-review MWV-N3). The list may only shrink.", tables, known }, null, 2) + "\n");
  console.log(`wrote ${known.length} entries over ${tables.length} tables`);
} else console.log(JSON.stringify({ tables, known }, null, 2));
