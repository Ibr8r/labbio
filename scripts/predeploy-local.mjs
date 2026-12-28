// Run before asking Railway to deploy the demo. Stops at the first failure.
//   1. git: on claude/platform-review, nothing uncommitted, HEAD pushed (origin has the same commit)
//   2. the version live now is the last version recorded as stable in docs/ops/demo-releases.json
//      (read from the live /api/health; for builds older than that field, pass --live=<sha> read from Railway's
//      deployment list, never from memory)
//   3. pnpm check, unit tests, build, and the integration suite on a fresh database (IT_DATABASE_URL, a local test DB)
//   4. the MWV suites on a second fresh database (IT_MWV_DATABASE_URL) and the MWV inventory check
//   5. GitHub CI (.github/workflows/ci.yml) ran on this exact commit and every job passed; it waits for running jobs
//      (up to --ci-wait=<minutes>, default 40). No answer from GitHub, a missing job or any other result stops here.
// Then deploy that exact commit (Railway redeploy with commitSha). Railway's pre-deploy gate (scripts/predeploy-gate.mjs)
// checks the database disk, takes and verifies the backup, runs the restore check and the unit tests before the new
// version starts; scripts/postdeploy-verify.mjs checks the live version afterwards.
import { execSync, spawnSync } from "node:child_process";
import fs from "node:fs";

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
const base = arg("url") || "https://labbio-demo.up.railway.app";
const say = (...a) => console.log("[predeploy]", ...a);
const stop = (why) => { console.error(`[predeploy] STOP: ${why}`); process.exit(1); };
const sh = (c) => execSync(c, { encoding: "utf8" }).trim();

// 1. git
const branch = sh("git rev-parse --abbrev-ref HEAD");
if (branch !== "claude/platform-review") stop(`on ${branch}, not claude/platform-review`);
if (sh("git status --porcelain")) stop("uncommitted changes");
sh("git fetch -q origin claude/platform-review");
const head = sh("git rev-parse HEAD");
if (head !== sh("git rev-parse origin/claude/platform-review")) stop("HEAD is not pushed");
say(`commit to deploy: ${head}`);

// 2. the live version is the last recorded stable version
const releases = JSON.parse(fs.readFileSync("docs/ops/demo-releases.json", "utf8"));
const stable = [...releases].reverse().find((r) => r.status === "stable");
if (!stable) stop("no stable release recorded in docs/ops/demo-releases.json");
let liveCommit = null;
try {
  const r = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(15000) });
  liveCommit = (await r.json()).commit ?? null;
} catch (e) { stop(`live site unreachable: ${e.message}`); }
liveCommit = liveCommit || arg("live") || null;
if (!liveCommit) stop("the live site does not report its commit; pass --live=<sha> from Railway's deployment list");
if (!stable.commit.startsWith(liveCommit.slice(0, 7))) stop(`live commit ${liveCommit} is not the last stable release ${stable.commit} (${stable.date}); find out why before deploying`);
say(`live = last stable release ${stable.commit} (deployment ${stable.deployment}, verified ${stable.date})`);

// 3. checks
const steps = [["typecheck", "pnpm", ["-s", "check"]], ["unit tests", "pnpm", ["-s", "test"]], ["build", "pnpm", ["-s", "build"]]];
const it = process.env.IT_DATABASE_URL;
if (!it) stop("IT_DATABASE_URL (a fresh local test database for the integration suite) is not set");
for (const [name, cmd, args] of steps) {
  say(`${name}...`);
  if (spawnSync(cmd, args, { stdio: "inherit" }).status !== 0) stop(`${name} failed`);
}
say("integration suite on a fresh database...");
const env = { ...process.env, DATABASE_URL: it, LABBIO_INTEGRATION: "1", APP_ENV: "test", DISABLE_WORKERS: "1",
  LOCAL_STORAGE_DIR: process.env.IT_STORAGE_DIR || "/tmp/labbio-it-files", SESSION_SECRET: process.env.IT_SESSION_SECRET || "it-secret-0123456789abcdef0123456789" };
if (spawnSync("pnpm", ["-s", "db:migrate"], { stdio: "inherit", env }).status !== 0) stop("migrations on the test database failed");
if (spawnSync("npx", ["vitest", "run", "server/integration.acceptance.test.ts"], { stdio: "inherit", env }).status !== 0) stop("integration suite failed");
// 4. Master Workflow Validation on its own fresh database (it needs DB-GLOBAL over MWV data only, and test triggers:
//    TRIGGER privilege and log_bin_trust_function_creators=1 on that local test server)
const mwv = process.env.IT_MWV_DATABASE_URL;
if (!mwv) stop("IT_MWV_DATABASE_URL (a second fresh local test database for the MWV suites) is not set");
if (mwv === it) stop("IT_MWV_DATABASE_URL must be a different database from IT_DATABASE_URL");
say("Master Workflow Validation suites on a fresh database...");
const envMwv = { ...env, DATABASE_URL: mwv };
if (spawnSync("pnpm", ["-s", "db:migrate"], { stdio: "inherit", env: envMwv }).status !== 0) stop("migrations on the MWV test database failed");
if (spawnSync("pnpm", ["-s", "test:mwv"], { stdio: "inherit", env: envMwv }).status !== 0) stop("MWV suites failed");
if (spawnSync("pnpm", ["exec", "tsx", "scripts/mwv/inventory.ts", "--check"], { stdio: "inherit" }).status !== 0) stop("MWV inventory is behind the code (run pnpm mwv:inventory and review the change)");
// 5. GitHub CI on this exact commit: every required job passed (fails closed)
const CI_JOBS = ["Typecheck, unit tests, build", "Acceptance scenarios (MySQL)", "MWV inventory is up to date with the code", "Master Workflow Validation (MySQL)"];
const ciWaitMin = Number(arg("ci-wait") ?? 40);
const ciDeadline = Date.now() + ciWaitMin * 60_000;
const readChecks = () => {
  const r = spawnSync("gh", ["api", `repos/Ibr8r/labbio/commits/${head}/check-runs?per_page=100`], { encoding: "utf8" });
  if (r.status !== 0) stop(`GitHub did not answer about CI for ${head}: ${(r.stderr || r.error?.message || "").trim().slice(0, 200)}`);
  try { return JSON.parse(r.stdout).check_runs ?? []; } catch { stop("GitHub's CI answer could not be read"); }
};
for (;;) {
  const runs = readChecks();
  const latest = new Map();
  for (const c of runs) { const prev = latest.get(c.name); if (!prev || Date.parse(c.started_at ?? 0) > Date.parse(prev.started_at ?? 0)) latest.set(c.name, c); }
  const missing = CI_JOBS.filter((n) => !latest.has(n));
  const pending = CI_JOBS.filter((n) => latest.get(n)?.status !== "completed");
  const failed = CI_JOBS.filter((n) => latest.get(n)?.status === "completed" && latest.get(n)?.conclusion !== "success");
  if (failed.length) stop(`GitHub CI failed on ${head.slice(0, 7)}: ${failed.map((n) => `${n} (${latest.get(n).conclusion})`).join(", ")}`);
  if (!missing.length && !pending.length) { say(`GitHub CI passed on ${head.slice(0, 7)}: ${CI_JOBS.length} jobs`); break; }
  if (Date.now() > ciDeadline) stop(`GitHub CI not finished on ${head.slice(0, 7)} after ${ciWaitMin} min (missing: ${missing.join(", ") || "none"}; running: ${pending.join(", ") || "none"})`);
  say(`waiting for GitHub CI on ${head.slice(0, 7)} (missing: ${missing.length}, running: ${pending.length})`);
  await new Promise((r) => setTimeout(r, 30_000));
}

say(`all local checks and GitHub CI passed. Deploy exactly ${head} (Railway redeploy with commitSha), then run scripts/postdeploy-verify.mjs --expect=${head.slice(0, 7)}`);
