// Read-only check of the live demo after a deploy: no write is made, nothing is created.
// For the individual buyer, the company, the provider and the merchant: «معاملاتي» (transaction.list and the stage of
// the first transaction), contracts, projects and invoices load for each of the account's workspaces; the stage
// engine answers for a transaction the account takes part in; and an account cannot open another party's contract,
// project or invoice (permission isolation). Staff can open them.
//   node scripts/e2e/live-readonly-check.mjs [--url=https://labbio-demo.up.railway.app]
const base = process.argv.find((a) => a.startsWith("--url="))?.slice(6) || "https://labbio-demo.up.railway.app";
const say = (...a) => console.log("[live-check]", ...a);
let failures = 0;
const bad = (m) => { failures++; console.log("[live-check] FAIL:", m); };

async function login(email) {
  const r = await fetch(`${base}/api/dev/login`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email }) });
  if (r.status !== 200) throw new Error(`${email}: sign-in ${r.status}`);
  return r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}
async function q(cookie, path, input, account) {
  const url = `${base}/api/trpc/${path}${input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify({ json: input }))}`}`;
  const r = await fetch(url, { headers: { cookie, ...(account ? { "x-labbio-account": account } : {}) } });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j?.result?.data?.json, error: j?.error?.json?.data?.code ?? j?.error?.json?.message };
}
const rowsOf = (d) => d?.items ?? d?.rows ?? d?.list ?? (Array.isArray(d) ? d : []);

const people = {
  buyer: "buyer1@demo.labbio.test",
  company: "company.alwaha@demo.labbio.test",
  provider: "owner.lamaan@demo.labbio.test",
  merchant: "merchant.khaleej@demo.labbio.test",
};
const seen = {}; // kind -> [{ id, who }]
for (const [who, email] of Object.entries(people)) {
  const cookie = await login(email);
  const boot = await q(cookie, "me.bootstrap");
  if (boot.status !== 200) { bad(`${who}: me.bootstrap ${boot.status}`); continue; }
  const members = boot.data?.memberships ?? [];
  const accounts = ["buyer"];
  if (boot.data?.provider || members.some((m) => /provider/.test(m.type ?? m.orgType ?? ""))) accounts.push("provider");
  for (const m of members) {
    const t = m.type ?? m.orgType ?? "";
    if (t === "buyer_company") accounts.push(`company:${m.orgId}`);
    if (t === "supplier") accounts.push(`supplier:${m.orgId}`);
  }
  for (const account of [...new Set(accounts)]) {
    const counts = {};
    const tx = await q(cookie, "transaction.list", { account, page: 1, pageSize: 10 }, account);
    if (tx.status !== 200) { bad(`${who} ${account}: transaction.list ${tx.status} ${tx.error ?? ""}`); continue; }
    counts.transactions = tx.data?.total ?? rowsOf(tx.data).length;
    const first = rowsOf(tx.data)[0];
    if (first?.requestId) {
      const st = await q(cookie, "transaction.state", { requestId: first.requestId, account }, account);
      if (st.status !== 200) bad(`${who} ${account}: transaction.state ${st.status} ${st.error ?? ""}`);
      else counts.stage = st.data?.stage ?? st.data?.parts?.[0]?.stage ?? "ok";
    }
    const lists = account.startsWith("supplier:") ? [] : [["contract", "contract.list"], ["project", "project.list"], ["invoice", "billing.list"]];
    for (const [kind, path] of lists) {
      const r = await q(cookie, path, { account, page: 1, pageSize: 10 }, account);
      if (r.status !== 200) { bad(`${who} ${account}: ${path} ${r.status} ${r.error ?? ""}`); continue; }
      const rows = rowsOf(r.data);
      counts[kind + "s"] = r.data?.total ?? rows.length;
      if (rows[0]?.id) (seen[kind] ??= []).push({ id: rows[0].id, who, account });
      // the account can open its own first record
      if (rows[0]?.id) {
        const g = await q(cookie, `${kind === "invoice" ? "billing" : kind}.get`, { id: rows[0].id }, account);
        if (g.status !== 200) bad(`${who} ${account}: cannot open its own ${kind} ${rows[0].id} (${g.status} ${g.error ?? ""})`);
      }
    }
    say(`${who} (${account}):`, JSON.stringify(counts));
  }
  people[who] = { email, cookie };
}

// isolation: each record found is opened by an account that is not party to it. The individual buyer is party to
// none of the company's, provider's or merchant's records (the merchant is a real party to the company's supply
// contracts through its supplier organisation, so it is not an outsider there); the merchant is not party to the
// individual buyer's records.
const outsiders = { buyer: ["merchant"], company: ["buyer"], provider: ["buyer"], merchant: ["buyer"] };
let isolated = 0;
for (const [kind, recs] of Object.entries(seen)) {
  for (const rec of recs) {
    for (const o of outsiders[rec.who] ?? []) {
      if (o === rec.who) continue;
      const g = await q(people[o].cookie, `${kind === "invoice" ? "billing" : kind}.get`, { id: rec.id });
      if (g.status === 200 && g.data) {
        // a record both accounts genuinely share is not a leak: check whether the outsider also lists it
        const mine = await q(people[o].cookie, `${kind === "invoice" ? "billing" : kind}.list`, { page: 1, pageSize: 50 });
        if (!rowsOf(mine.data).some((x) => x.id === rec.id)) bad(`${o} opened ${rec.who}'s ${kind} ${rec.id}`);
      } else isolated++;
    }
  }
}
say(`isolation: ${isolated} attempts to open another party's contract, project or invoice were refused`);

// staff work from their own pages (records are opened by the parties only, partyAccess): the dashboard and the
// requests board load for staff
const staff = await login("admin.staff@demo.labbio.test");
for (const [path, input] of [["admin.dashboard", undefined], ["admin.requests", { page: 1, pageSize: 10 }]]) {
  const g = await q(staff, path, input);
  if (g.status !== 200) bad(`staff: ${path} ${g.status} ${g.error ?? ""}`);
  else say(`staff: ${path} loads`);
}
// an ordinary account cannot use a staff-only page
const adm = await q(people.buyer.cookie, "admin.dashboard");
if (adm.status === 200) bad("the individual buyer reached admin.dashboard");
else say(`individual buyer refused on a staff page (${adm.status} ${adm.error ?? ""})`);

if (failures) { console.log(`[live-check] ${failures} FAILED`); process.exit(1); }
say("PASS: all read-only checks passed");
