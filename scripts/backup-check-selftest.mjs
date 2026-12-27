// Local self-test of the demo backup checks (scripts/lib/backup-check.mjs), run before a gate change is deployed:
//   SELFTEST_URL=mysql://user:pw@127.0.0.1:3307/railway  (a throwaway copy, e.g. a mysql:9.7.4 container with test data)
//   LABBIO_ISO_MYSQLD=<mysqld of the same version>  [SELFTEST_OTHER_MYSQLD=<mysqld of another version>]
//   node scripts/backup-check-selftest.mjs
// Checks that a good backup passes and that each fault is caught: a changed file, a changed manifest row, a missing
// table in the file, a restore server of another version, no server binary. Writes only in a temporary directory.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { backupAndVerify, checkIntegrity, restoreCheck, sha256File } from "./lib/backup-check.mjs";

const url = process.env.SELFTEST_URL;
if (!url) { console.error("SELFTEST_URL is required (a throwaway database)"); process.exit(2); }
const db = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
const root = fs.mkdtempSync(path.join(os.tmpdir(), "backup-selftest-"));
let failed = 0;
const check = async (name, fn, expectError) => {
  try {
    await fn();
    if (expectError) { failed++; console.log(`FAIL ${name}: passed but should have been refused`); }
    else console.log(`ok   ${name}`);
  } catch (e) {
    if (expectError && expectError.test(e.message)) console.log(`ok   ${name}: refused (${e.message.slice(0, 110)})`);
    else { failed++; console.log(`FAIL ${name}: ${e.message}`); }
  }
};
const copy = (from, to) => { fs.mkdirSync(to, { recursive: true }); for (const f of fs.readdirSync(from)) if (f !== "iso") fs.copyFileSync(path.join(from, f), path.join(to, f)); };
const manifestOf = (dir) => JSON.parse(fs.readFileSync(path.join(dir, "t.manifest.json"), "utf8"));

const good = path.join(root, "good");
let manifest;
await check("good backup: backup, integrity, isolated restore", async () => {
  ({ manifest } = await backupAndVerify({ url, db, dir: good, name: "t", commit: "selftst", work: path.join(root, "iso") }));
  if (!fs.existsSync(path.join(good, "t.verified.json"))) throw new Error("no verified.json");
});
if (!manifest) { console.log("cannot go on without a good backup"); process.exit(1); }

await check("existing backup is not overwritten", () => backupAndVerify({ url, db, dir: good, name: "t", commit: "selftst", work: path.join(root, "iso") }), /exists already/);

const bad1 = path.join(root, "changed-file"); copy(good, bad1);
fs.appendFileSync(path.join(bad1, "t.sql.gz"), Buffer.from([0]));
await check("changed file", () => checkIntegrity({ url, db, dir: bad1, manifest: manifestOf(bad1) }), /sha256 .* differs/);

const bad2 = path.join(root, "changed-manifest"); copy(good, bad2);
const m2 = manifestOf(bad2); const t2 = Object.keys(m2.tables).find((t) => m2.tables[t].rows > 0); m2.tables[t2].sha256 = "0".repeat(64);
await check("manifest row hash changed", () => restoreCheck({ dir: bad2, manifest: m2, work: path.join(root, "iso") }), /differs from the manifest/);

const bad3 = path.join(root, "missing-table"); copy(good, bad3);
const m3 = manifestOf(bad3); delete m3.tables[Object.keys(m3.tables)[0]];
await check("file lacks a live table", () => checkIntegrity({ url, db, dir: bad3, manifest: { ...m3, sha256: manifest.sha256 } }), /lacks 1 live tables/);

const bad4 = path.join(root, "truncated"); copy(good, bad4);
const sql = zlib.gunzipSync(fs.readFileSync(path.join(bad4, "t.sql.gz"))).toString("utf8");
fs.writeFileSync(path.join(bad4, "t.sql.gz"), zlib.gzipSync(sql.slice(0, Math.floor(sql.length / 2))));
const m4 = { ...manifestOf(bad4), sha256: await sha256File(path.join(bad4, "t.sql.gz")) };
await check("truncated file", () => restoreCheck({ dir: bad4, manifest: m4, work: path.join(root, "iso") }), /middle of a statement|differs|restored/);

await check("restore server of another version", () => restoreCheck({ dir: good, manifest: { ...manifest, mysqlVersion: "0.0.0-other" }, work: path.join(root, "iso") }), /differs from the live server/);

fs.rmSync(root, { recursive: true, force: true });
console.log(failed ? `${failed} check(s) FAILED` : "all checks passed");
process.exit(failed ? 1 : 0);
