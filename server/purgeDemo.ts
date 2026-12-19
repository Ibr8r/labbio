/**
 * Removes the labelled demo dataset created by `pnpm seed:demo`.
 *
 *   pnpm demo:purge            # dry run: prints how many rows per table would be deleted
 *   pnpm demo:purge --yes      # actually deletes
 *
 * Demo rows are identified by demo users (loginMethod='demo' / openId 'demo:<email>') and then by
 * every row that references those users or any entity created by them (requests, quotations, awards,
 * contracts, projects, invoices, messages, notifications, audit entries, organizations, providers...).
 * The database has no foreign keys, so the script walks the dependency graph itself:
 *  - user-referencing columns (e.g. buyerUserId, providerUserId, actorUserId, userId) are matched to demo users;
 *  - every other "<entity>Id" column is matched to ids already collected;
 *  - this is repeated until no new ids are found, then all collected rows are deleted.
 * Seed data (countries, regions, taxes, catalog, CMS, settings, plans) is protected and never touched.
 *
 * Refuses to run when APP_ENV=production.
 */
import { sql } from "drizzle-orm";
import { db } from "./services/core";

const PROTECTED = new Set([
  "users", // handled explicitly at the end
  "system_settings",
  "countries",
  "regions",
  "currencies",
  "tax_rules",
  "taxRules",
  "permissions",
  "role_permissions",
  "cms_pages",
  "cmsPages",
  "faqs",
  "faq",
  "categories",
  "category_fields",
  "categoryFields",
  "plans",
  "plan_features",
  "feature_flags",
  "flags",
  "settings",
]);

type Row = Record<string, unknown>;
const rowsOf = (res: unknown): Row[] => ((Array.isArray(res) ? res[0] : (res as { rows?: Row[] })?.rows) ?? []) as Row[];
const USER_COL = (c: string) => c === "userId" || c === "User" + "Id" || /UserId$/.test(c);
const ENTITY_COL = (c: string) => c !== "id" && /Id$/.test(c) && !USER_COL(c);
const BATCH = 400;

async function main() {
  const yes = process.argv.includes("--yes");
  if (process.env.APP_ENV === "production") {
    console.error("refusing to purge demo data with APP_ENV=production");
    process.exit(1);
  }
  const d = db();
  const demoUsers = await d.execute(sql`SELECT id FROM users WHERE loginMethod = 'demo' OR openId LIKE 'demo:%' OR openId LIKE 'seed-demo-%' OR email LIKE '%@demo.labbio.test'`);
  const userIds = rowsOf(demoUsers).map((r) => Number(r.id));
  console.log(`[demo:purge] demo users found: ${userIds.length}`);
  if (!userIds.length) {
    console.log("[demo:purge] nothing to do");
    process.exit(0);
  }
  const cols = rowsOf(
    await d.execute(sql`SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION`),
  ) as Array<{ t: string; c: string }>;
  const tables = new Map<string, string[]>();
  for (const { t, c } of cols) tables.set(t, [...(tables.get(t) ?? []), c]);
  const names = [...tables.keys()].filter((t) => !PROTECTED.has(t));

  const ids = new Set<string>();
  const perTable = new Map<string, number>();

  async function collect(table: string, col: string, values: unknown[]) {
    if (!values.length) return;
    for (let i = 0; i < values.length; i += BATCH) {
      const part = values.slice(i, i + BATCH);
      const q = sql`SELECT id FROM ${sql.identifier(table)} WHERE ${sql.identifier(col)} IN (${sql.join(part.map((v) => sql`${v}`), sql`, `)})`;
      for (const r of rowsOf(await d.execute(q))) {
        const id = String(r.id);
        if (!ids.has(id)) {
          ids.add(id);
          perTable.set(table, (perTable.get(table) ?? 0) + 1);
        }
      }
    }
  }

  let added = 1;
  for (let round = 0; round < 12 && added > 0; round++) {
    const before = ids.size;
    for (const t of names) {
      const tcols = tables.get(t) ?? [];
      if (!tcols.includes("id")) continue;
      for (const c of tcols) {
        if (USER_COL(c)) await collect(t, c, userIds);
        else if (ENTITY_COL(c) && ids.size) await collect(t, c, [...ids]);
      }
    }
    added = ids.size - before;
    console.log(`[demo:purge] round ${round + 1}: +${added} rows (total ${ids.size})`);
  }

  const allIds = [...ids];
  let deleted = 0;
  if (yes) {
    for (const t of names) {
      if (!(tables.get(t) ?? []).includes("id")) continue;
      for (let i = 0; i < allIds.length; i += BATCH) {
        const part = allIds.slice(i, i + BATCH);
        const [res] = await d.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE id IN (${sql.join(part.map((v) => sql`${v}`), sql`, `)})`);
        deleted += Number((res as { affectedRows?: number }).affectedRows ?? 0);
      }
    }
    // rows keyed by the user id rather than an id (e.g. user_settings) and the demo users themselves
    for (const t of names) {
      const tcols = tables.get(t) ?? [];
      for (const c of tcols) {
        if (!USER_COL(c)) continue;
        for (let i = 0; i < userIds.length; i += BATCH) {
          const part = userIds.slice(i, i + BATCH);
          const [res] = await d.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE ${sql.identifier(c)} IN (${sql.join(part.map((v) => sql`${v}`), sql`, `)})`);
          deleted += Number((res as { affectedRows?: number }).affectedRows ?? 0);
        }
      }
    }
    await d.execute(sql`DELETE FROM users WHERE id IN (${sql.join(userIds.map((v) => sql`${v}`), sql`, `)})`);
    await d.execute(sql`DELETE FROM system_settings WHERE \`key\` = 'demo_seeded'`);
  }
  const summary = [...perTable.entries()].sort((a, b) => b[1] - a[1]);
  for (const [t, n] of summary) console.log(`  ${yes ? "deleted" : "would delete"} ${String(n).padStart(6)}  ${t}`);
  console.log(`[demo:purge] ${yes ? `deleted ${deleted} rows and ${userIds.length} demo users` : `dry run: ${allIds.length} rows + ${userIds.length} users would be removed (re-run with --yes)`}`);
  process.exit(0);
}

main().catch((e) => {
  console.error("[demo:purge] failed:", e);
  process.exit(1);
});
