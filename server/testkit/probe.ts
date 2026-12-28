/**
 * MWV SEC sweeps: builds, from a procedure's zod input schema, the smallest input it accepts, with the id fields set
 * to a chosen victim's ids. Used to call every procedure as an outsider and check it refuses (or succeeds without
 * leaking or changing the victim's data). zod 4 internals (_zod.def) are read, nothing is guessed from names alone
 * except which victim id goes into which id field.
 */
type Def = { type: string; [k: string]: unknown };
type Z = { _zod?: { def: Def }; shape?: Record<string, Z> };

const def = (z: Z): Def => (z?._zod?.def ?? { type: "unknown" }) as Def;
function checks(d: Def) {
  const out: Record<string, unknown> = {};
  for (const c of (d.checks as Z[] | undefined) ?? []) {
    const cd = def(c) as Def & { check?: string; minimum?: number; maximum?: number; value?: number; format?: string; length?: number; inclusive?: boolean };
    if (cd.check === "min_length") out.min = cd.minimum;
    if (cd.check === "max_length") out.max = cd.maximum;
    if (cd.check === "length_equals") out.len = cd.length;
    if (cd.check === "greater_than") out.gt = cd.value;
    if (cd.check === "less_than") out.lt = cd.value;
    if (cd.check === "string_format") out.format = cd.format;
    if (cd.check === "number_format") out.int = true;
  }
  return out;
}

export type IdPick = (key: string, path: string) => string | undefined;

/** a value the schema accepts; `key` is the field name it is for, `path` the procedure */
export function sample(z: Z, key: string, path: string, pick: IdPick, depth = 0): unknown {
  const d = def(z);
  if (depth > 6) return undefined;
  switch (d.type) {
    case "optional": case "nullable": case "default": case "prefault": case "catch": case "readonly": case "nonoptional": {
      // an optional id is filled (that is what a probe is about); other optional fields are left out
      if (/(^id$|Id$)/.test(key)) return sample(d.innerType as Z, key, path, pick, depth + 1);
      if (/Ids$/.test(key)) return sample(d.innerType as Z, key, path, pick, depth + 1);
      if (d.type === "default" || d.type === "prefault") return typeof d.defaultValue === "function" ? (d.defaultValue as () => unknown)() : d.defaultValue;
      return undefined;
    }
    case "pipe": return sample(d.in as Z, key, path, pick, depth + 1);
    case "lazy": return sample((d.getter as () => Z)(), key, path, pick, depth + 1);
    case "object": {
      const shape = (z.shape ?? (d.shape as Record<string, Z>)) || {};
      const o: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(shape)) { const x = sample(v, k, path, pick, depth + 1); if (x !== undefined) o[k] = x; }
      return o;
    }
    case "string": {
      const c = checks(d);
      if (/(^id$|Id$)/.test(key) || /Ids$/.test(key)) { const id = pick(key.replace(/s$/, ""), path); if (id) return id; }
      if (c.format === "email") return "mwv.probe@labbio.test";
      if (c.format === "url") return "https://labbio.test/probe";
      if (c.format === "uuid" || c.format === "guid") return "00000000-0000-4000-8000-000000000000";
      if (c.format === "datetime" || c.format === "iso_datetime") return new Date().toISOString();
      if (c.format === "date" || c.format === "iso_date") return new Date().toISOString().slice(0, 10);
      if (c.format === "regex" || c.format === "e164") return /phone/i.test(key) ? "+971500000000" : "probe";
      const len = (c.len as number | undefined) ?? Math.max(Number(c.min ?? 0), 12);
      const base = /amount|price|total|fee|budget|pct|rate|delta/i.test(key) ? "1.00" : "MWV probe text, ignore";
      return base.length >= len ? base.slice(0, Math.max(len, Number(c.max ?? 9999) < base.length ? Number(c.max) : base.length)) : base.padEnd(len, "x");
    }
    case "number": case "int": { const c = checks(d); const v = Math.max(1, Number(c.gt ?? 0) + 1); return c.lt !== undefined && v >= Number(c.lt) ? Number(c.lt) - 1 : v; }
    case "bigint": return 1n;
    case "boolean": return true;
    case "date": return new Date();
    case "literal": return (d.values as unknown[])[0];
    case "enum": return Object.values(d.entries as Record<string, unknown>)[0];
    case "nan": return NaN;
    case "array": {
      const c = checks(d);
      const one = sample(d.element as Z, key, path, pick, depth + 1);
      const n = Math.max(1, Number(c.min ?? 1));
      return one === undefined ? [] : Array.from({ length: n }, () => one);
    }
    case "tuple": return (d.items as Z[]).map((x) => sample(x, key, path, pick, depth + 1));
    case "record": return {};
    case "union": return sample((d.options as Z[])[0], key, path, pick, depth + 1);
    case "discriminatedUnion": return sample((d.options as Z[])[0], key, path, pick, depth + 1);
    case "intersection": return { ...(sample(d.left as Z, key, path, pick, depth + 1) as object), ...(sample(d.right as Z, key, path, pick, depth + 1) as object) };
    case "any": case "unknown": return undefined;
    default: return undefined;
  }
}

export type ProcInfo = { path: string; type: "query" | "mutation" | "subscription"; inputs: Z[] };
export function procedures(router: unknown): ProcInfo[] {
  const p = (router as { _def: { procedures: Record<string, { _def: { type: ProcInfo["type"]; inputs?: Z[] } }> } })._def.procedures;
  return Object.entries(p).map(([path, x]) => ({ path, type: x._def.type, inputs: x._def.inputs ?? [] }));
}
/** the merged input for a procedure (most have one zod object; chained inputs are merged) */
export function probeInput(pr: ProcInfo, pick: IdPick): unknown {
  if (!pr.inputs.length) return undefined;
  const parts = pr.inputs.map((z) => sample(z, "", pr.path, pick));
  if (parts.every((x) => x && typeof x === "object" && !Array.isArray(x))) return Object.assign({}, ...parts);
  return parts[0];
}

export async function call(c: unknown, path: string, input: unknown): Promise<{ ok: true; data: unknown } | { ok: false; code: string; zod: boolean; message: string }> {
  const fn = path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], c) as ((i: unknown) => Promise<unknown>) | undefined;
  if (typeof fn !== "function") return { ok: false, code: "NO_SUCH_PROCEDURE", zod: false, message: path };
  try { return { ok: true, data: await fn(input) }; } catch (e) {
    const err = e as { code?: string; message?: string; cause?: { name?: string; issues?: unknown } };
    const zod = Boolean(err.cause && (err.cause.name === "ZodError" || err.cause.name === "$ZodError" || Array.isArray(err.cause.issues)));
    return { ok: false, code: err.code ?? "ERROR", zod, message: String(err.message ?? e).slice(0, 200) };
  }
}
