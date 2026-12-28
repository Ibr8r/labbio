/**
 * MWV: test-run observer. With MWV_COVERAGE_FILE set (test runs only), every API call and every state-machine check is
 * appended to that file as one JSON line, so the coverage matrix counts what the tests really exercised. Unset (the
 * demo and production), nothing is recorded and nothing is loaded.
 */
import { appendFileSync } from "node:fs";
import { smObserver, type Actor, type SM } from "../domain/statemachine";
import * as machines from "../domain/statemachine";

// never in production, even if the variable were set there by mistake
const file = process.env.NODE_ENV === "production" || process.env.APP_ENV === "production" ? undefined : process.env.MWV_COVERAGE_FILE;
export const observing = !!file;
const testName = () => (globalThis as { __mwvTest?: string }).__mwvTest ?? null;

function write(ev: Record<string, unknown>) {
  if (!file) return;
  try { appendFileSync(file, JSON.stringify({ ...ev, test: testName() }) + "\n"); } catch { /* a coverage write never fails a test */ }
}

export function recordProcedure(path: string, type: string, ok: boolean, code?: string, signedIn?: boolean, admin?: boolean) {
  write({ k: "proc", path, type, ok, code: code ?? null, signedIn: !!signedIn, admin: !!admin });
}

if (observing) {
  const names = new Map<unknown, string>();
  for (const [name, v] of Object.entries(machines)) if (name.endsWith("_SM") && v && typeof v === "object") names.set(v, name);
  smObserver.fn = (sm: SM<string>, from: string, to: string, by: Actor, ok: boolean) => write({ k: "sm", sm: names.get(sm) ?? "unknown", from, to, by, ok });
}
