// After a demo deploy: checks the version people now reach. Exit 0 only when every check passes.
//   - /api/health answers ok and reports the expected commit (--expect=<sha7>)
//   - the main page and its script load
//   - the buyer, company, provider, merchant and staff demo accounts sign in and load «بانتظارك» (pending.list)
// On success, record the release as stable in docs/ops/demo-releases.json (with the deployment id and the Railway
// verifiers), so the next deploy can check that the live version is the last stable one.
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split("=")[1];
const base = arg("url") || "https://labbio-demo.up.railway.app";
const expect = arg("expect");
const say = (...a) => console.log("[postdeploy]", ...a);
const fail = (why) => { console.error(`[postdeploy] FAIL: ${why}`); process.exit(1); };
if (!expect || !/^[0-9a-f]{7}$/.test(expect)) fail("--expect=<7-character commit> is required");

const health = await (await fetch(`${base}/api/health`)).json().catch(() => ({}));
if (health.status !== "ok") fail("health check did not answer ok");
if (health.commit !== expect) fail(`live commit ${health.commit ?? "(not reported)"} is not ${expect}`);
say(`health ok, commit ${health.commit}`);

const home = await fetch(`${base}/`);
const html = await home.text();
const js = html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
if (home.status !== 200 || !js) fail("main page did not load");
if ((await fetch(base + js)).status !== 200) fail("main script did not load");
say("main page and script load");

const emails = (arg("accounts") || "buyer1,company.alwaha,owner.lamaan,merchant.khaleej,admin.staff").split(",").map((e) => `${e}@demo.labbio.test`);
for (const email of emails) {
  const r = await fetch(`${base}/api/dev/login`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email }) });
  if (r.status !== 200) fail(`${email}: sign-in ${r.status}`);
  const cookie = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const me = await (await fetch(`${base}/api/trpc/auth.me`, { headers: { cookie } })).json();
  if (!(me?.result?.data?.json ?? me?.result?.data)?.id) fail(`${email}: no session`);
  const p = await fetch(`${base}/api/trpc/pending.list`, { headers: { cookie } });
  if (p.status !== 200) fail(`${email}: pending.list ${p.status}`);
  say(`${email}: signed in, «بانتظارك» loads`);
}
say(`PASS: ${expect} is live and works. Record it as stable in docs/ops/demo-releases.json.`);
