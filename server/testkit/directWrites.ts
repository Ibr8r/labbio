/** MWV SM-DIRECT-WRITES: find code that sets a guarded table's status column itself instead of going through moveStatus. */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function tsFiles(dir: string, out: string[] = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (!["node_modules", "testkit", "mwv"].includes(f)) tsFiles(p, out); }
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts")) out.push(p);
  }
  return out;
}
/** `.update(s.table).set({ …status: … })` — the update of a guarded table that sets its status column itself */
export function directStatusWrites(root: string, tables: string[]) {
  const found: string[] = [];
  const re = /\.update\(s\.(\w+)\)\s*\.set\(\s*\{([^}]*)\}/g;
  for (const file of tsFiles(join(root, "server"))) {
    if (file.endsWith("transitions.ts")) continue;
    const src = readFileSync(file, "utf8");
    for (const mm of src.matchAll(re)) {
      if (!tables.includes(mm[1]) || !/(^|[\s,{])status\s*:/.test(mm[2])) continue;
      const lineNo = src.slice(0, mm.index).split("\n").length;
      const fn = file.slice(root.length + 1);
      found.push(`${fn}:${mm[1]}:${src.split("\n")[lineNo - 1].trim().slice(0, 80)}`);
    }
  }
  return found;
}

