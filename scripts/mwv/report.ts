/**
 * MWV: the final report. Joins the case catalogue (server/mwv/cases.ts) with what the runs actually recorded:
 *   docs/review/mwv/results-*.jsonl and docs/review/mwv/browser/results-browser.jsonl  {id, ok, actual} per MWV case
 *   docs/review/mwv/vitest/*.json   vitest JSON reports (unit SM-/FIN- tests, the MWV run, the acceptance run for `ref`)
 *   docs/review/mwv/load/*.json     PERF-LOAD tiers
 *   docs/review/mwv/coverage.json   procedure and state-machine coverage (scripts/mwv/coverage.ts)
 * and writes docs/review/mwv/REPORT-ar.md and docs/review/mwv/matrix.json.
 *   pnpm exec tsx scripts/mwv/report.ts
 * A case counts as passed only when a run recorded it passing. A known bug, a gap or a case without a result never counts.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { CASES, type MwvCase } from "../../server/mwv/cases";

const DIR = "docs/review/mwv";
type Status = "pass" | "fail" | "known_bug" | "gap" | "not_tested";
const LABEL: Record<Status, string> = { pass: "نجح", fail: "فشل", known_bug: "فشل — خطأ معروف", gap: "غير منفذ — فجوة وظيفية", not_tested: "لم يُختبر" };
const SECTION: Record<string, string> = { WF: "دورات العمل", EX: "الاستثناءات", FIN: "التدقيق المالي", SEC: "الأمن والعزل", SM: "آلات الحالة", DB: "سلامة القاعدة", BR: "المتصفح وتجربة الاستخدام", PERF: "الأداء والحِمل" };
const TYPE_AR: Record<string, string> = { service: "خدمة", supply: "توريد", rental: "إيجار", recurring: "صيانة دورية", "—": "عابر لكل الأنواع" };

// 1. recorded MWV results
const results = new Map<string, { ok: boolean; actual: string; src: string }>();
const jsonl = [...readdirSync(DIR).filter((f) => /^results-.*\.jsonl$/.test(f)).map((f) => `${DIR}/${f}`), `${DIR}/browser/results-browser.jsonl`].filter(existsSync);
for (const f of jsonl) for (const line of readFileSync(f, "utf8").split("\n")) if (line.trim()) {
  const r = JSON.parse(line) as { id: string; ok: boolean; actual?: string };
  results.set(r.id, { ok: r.ok, actual: r.actual ?? "", src: f.replace(`${DIR}/`, "") });
}
// 2. vitest assertions (full names)
type Assertion = { name: string; status: string; file: string };
const asserts: Assertion[] = [];
const vdir = `${DIR}/vitest`;
if (existsSync(vdir)) for (const f of readdirSync(vdir).filter((x) => x.endsWith(".json"))) {
  const j = JSON.parse(readFileSync(`${vdir}/${f}`, "utf8")) as { testResults: Array<{ name: string; assertionResults: Array<{ fullName: string; status: string }> }> };
  for (const tr of j.testResults) for (const a of tr.assertionResults) asserts.push({ name: a.fullName, status: a.status, file: tr.name.replace(/^.*\/labbio\//, "") });
}
// 3. load tiers
const loadDir = `${DIR}/load`;
const tiers = existsSync(loadDir) ? readdirSync(loadDir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`${loadDir}/${f}`, "utf8")) as Record<string, any>).sort((a, b) => a.N - b.N) : [];
const writeTiers = tiers.filter((t) => t.mode !== "read"), readTiers = tiers.filter((t) => t.mode === "read");
const coverage = existsSync(`${DIR}/coverage.json`) ? JSON.parse(readFileSync(`${DIR}/coverage.json`, "utf8")) : null;

function judge(c: MwvCase): { status: Status; actual: string; evidence: string } {
  if (c.gap) return { status: "gap", actual: c.gap, evidence: "—" };
  if (c.id === "PERF-LOAD") {
    if (!writeTiers.length) return { status: "not_tested", actual: "", evidence: "—" };
    const want = [1000, 10000, 100000];
    const missing = want.filter((n) => !writeTiers.some((t) => t.N === n && t.reached !== false));
    const bad = writeTiers.filter((t) => t.errorRatePct > 0 || t.invariants?.breaches > 0 || t.reached === false);
    const txt = writeTiers.map((t) => `${t.N}: ${t.ops} عملية${t.reached === false ? " (أوقفها الحد الزمني قبل الهدف)" : ""}، ${t.opsPerS} ع/ث، أخطاء ${t.errorRatePct}%`).join(" · ") + (missing.length ? ` · لم يكتمل: ${missing.join("، ")}` : "");
    return { status: bad.length || missing.length ? "fail" : "pass", actual: txt, evidence: "docs/review/mwv/load/" };
  }
  if (c.id === "PERF-READ") {
    if (!readTiers.length) return { status: "not_tested", actual: "", evidence: "—" };
    const bad = readTiers.filter((t) => t.errorRatePct > 0 || t.reached === false);
    return { status: bad.length ? "fail" : "pass", actual: readTiers.map((t) => `${t.ops} من ${t.N} قراءة${t.reached === false ? ` (أوقفها الحد الزمني ${t.maxS} ث)` : ""} على ${t.volume.req} طلباً، ${t.opsPerS} ق/ث، أخطاء ${t.errorRatePct}%`).join(" · "), evidence: "docs/review/mwv/load/" };
  }
  const r = results.get(c.id);
  if (r) {
    if (c.bug) return { status: "known_bug", actual: r.actual || `يفشل كما هو متوقع حتى يُصلح ${c.bug}`, evidence: r.src };
    return { status: r.ok ? "pass" : "fail", actual: r.actual, evidence: r.src };
  }
  const key = c.ref ?? c.id;
  const hits = asserts.filter((a) => (c.ref ? a.name.includes(key) : new RegExp(`(^|[ >])${key.replace(/[-]/g, "\\-")}( |$)`).test(a.name)));
  if (!hits.length) return { status: "not_tested", actual: "", evidence: "—" };
  const files = [...new Set(hits.map((h) => h.file))].join(", ");
  const failed = hits.filter((h) => h.status === "failed");
  const known = hits.filter((h) => /KNOWN BUG/.test(h.name));
  if (failed.length) return { status: "fail", actual: failed.map((h) => h.name).join(" | "), evidence: files };
  if (c.bug || known.length) return { status: "known_bug", actual: `${hits.length - known.length} اختبار نجح؛ ${known.map((k) => k.name.replace(/^.*KNOWN BUG /, "")).join("، ")} قائم (it.fails)`, evidence: files };
  if (hits.some((h) => h.status !== "passed")) return { status: "not_tested", actual: hits.map((h) => `${h.name}: ${h.status}`).join(" | "), evidence: files };
  return { status: "pass", actual: `${hits.length} اختبار نجح${c.ref ? " (اختبار قبول قائم)" : ""}`, evidence: files };
}

const rows = CASES.map((c) => ({ ...c, ...judge(c) }));
const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const tally = (xs: typeof rows) => ({ total: xs.length, pass: xs.filter((x) => x.status === "pass").length, fail: xs.filter((x) => x.status === "fail").length, bug: xs.filter((x) => x.status === "known_bug").length, gap: xs.filter((x) => x.status === "gap").length, none: xs.filter((x) => x.status === "not_tested").length });
const esc = (s: unknown) => String(s ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ");

const out: string[] = [];
out.push("# تقرير منظومة LabiBid Master Workflow Validation (MWV)", "");
out.push("مولَّد آلياً بـ `pnpm exec tsx scripts/mwv/report.ts` من نتائج التشغيل الفعلية، دون أي تقدير.");
out.push("لا تُحسب حالة ناجحة إلا إذا سجّل تشغيلٌ نجاحها. الخطأ المعروف والفجوة والحالة غير المختبرة لا تُحسب نجاحاً.", "");
const all = tally(rows);
out.push("## الخلاصة", "", `| الحالات | نجح | فشل | خطأ معروف | فجوة | لم يُختبر | نسبة النجاح الفعلية |`, `|---|---|---|---|---|---|---|`);
out.push(`| ${all.total} | ${all.pass} | ${all.fail} | ${all.bug} | ${all.gap} | ${all.none} | ${pct(all.pass, all.total)}% |`, "");

out.push("## التغطية حسب القسم", "", "| القسم | الحالات | نجح | فشل | خطأ معروف | فجوة | لم يُختبر | النسبة |", "|---|---|---|---|---|---|---|---|");
for (const sec of Object.keys(SECTION)) { const t = tally(rows.filter((r) => r.section === sec)); if (t.total) out.push(`| ${SECTION[sec]} (${sec}) | ${t.total} | ${t.pass} | ${t.fail} | ${t.bug} | ${t.gap} | ${t.none} | ${pct(t.pass, t.total)}% |`); }
out.push("");
out.push("## التغطية حسب نوع الطلب", "", "حالة تخص أكثر من نوع (مثل «service/supply») تُحسب لكل نوع منها.", "", "| نوع الطلب | الحالات | نجح | فشل | خطأ معروف | فجوة | لم يُختبر | النسبة |", "|---|---|---|---|---|---|---|---|");
for (const ty of Object.keys(TYPE_AR)) { const t = tally(rows.filter((r) => r.requestType.split("/").map((x) => x.trim()).includes(ty))); if (t.total) out.push(`| ${TYPE_AR[ty]} (${ty}) | ${t.total} | ${t.pass} | ${t.fail} | ${t.bug} | ${t.gap} | ${t.none} | ${pct(t.pass, t.total)}% |`); }
out.push("");
const modes = ["rfq", "auction", "sealed"];
out.push("### نوع الطلب × طريقة المنافسة (دورات العمل الكاملة WF-*)", "", `| النوع | ${modes.join(" | ")} |`, `|---|${modes.map(() => "---").join("|")}|`);
for (const ty of ["service", "supply", "rental", "recurring"]) out.push(`| ${TYPE_AR[ty]} | ${modes.map((m) => { const r = rows.find((x) => x.id === `WF-${ty.toUpperCase()}-${m.toUpperCase()}`); return r ? LABEL[r.status] : "—"; }).join(" | ")} |`);
out.push("");

if (coverage) {
  const p = coverage.procedures, sm = coverage.stateMachines, sec = coverage.security;
  out.push("## التغطية المقيسة من التشغيل (الإجراءات وآلات الحالة)", "", "المصدر `docs/review/mwv/coverage.json`، وتسجيله من `server/_core/testObserver.ts` أثناء التشغيل.", "", "| المقياس | القيمة |", "|---|---|");
  out.push(`| إجراءات نوديت | ${p.called}/${p.total} (${p.calledPct}%) |`, `| إجراءات اكتملت بنجاح مرة على الأقل | ${p.completed}/${p.total} (${p.completedPct}%) |`, `| إجراءات رُفضت مرة على الأقل (اختبار سلبي) | ${p.negative}/${p.total} (${p.negativePct}%) |`);
  if (sec?.idTaking) out.push(`| إجراءات تأخذ معرّفاً ورُفضت من حساب آخر | ${sec.idTaking.crossAccountRefused}/${sec.idTaking.total} (${sec.idTaking.pct}%) |`);
  if (sm?.throughServices) { const t = sm.throughServices; out.push(`| حالات بلغتها الخدمات الحقيقية | ${t.statesReached}/${t.states} (${t.statesPct}%) |`, `| انتقالات مسموحة مرّت بها الخدمات | ${t.allowedCovered}/${t.allowed} (${t.allowedPct}%) |`, `| انتقالات ممنوعة جُرّبت عبر الخدمات | ${t.forbiddenTried}/${t.forbidden} (${t.forbiddenPct}%) |`); }
  if (sm) out.push(`| آلات الحالة: كل الحالات والانتقالات (المسح على مستوى الآلة) | حالات ${sm.statesPct}% · مسموحة ${sm.allowedPct}% · ممنوعة ${sm.forbiddenPct}% |`);
  out.push("");
}
if (writeTiers.length) {
  out.push("## الحِمل (PERF-LOAD)", "", "كل دورة فيها 9 عمليات حقيقية عبر الواجهة البرمجية: نشر، وعرضان (حفظ وإرسال)، وقراءة الطلب، وترسية، و«معاملاتي»، والإشعارات. القاعدة معزولة وتراكمية: يبدأ كل مستوى على بيانات المستوى الذي قبله.", "");
  out.push("| العمليات | التزامن | الزمن (ث) | ع/ث | الأخطاء | p95 نشر | p95 عرض | p95 ترسية | p95 معاملاتي | p99 نشر | ذاكرة Node القصوى | معالج Node | معالج MySQL | «معاملاتي» قبل → بعد | الطلبات بعده | خرق السلامة |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const t of writeTiers) { const l = t.latencyMs; out.push(`| ${t.ops} | ${t.C} | ${t.wallS} | ${t.opsPerS} | ${t.errorRatePct}% ${Object.keys(t.errors).length ? esc(JSON.stringify(t.errors)) : ""} | ${l["request.publish"]?.p95} | ${l["quote.saveDraft+submit"]?.p95} | ${l["award.accept"]?.p95} | ${l["transaction.list"]?.p95} | ${l["request.publish"]?.p99} | ${t.node.rssPeakMB} MB | ${t.node.cpuPctOfOneCore}% | ${t.mysql.cpuPctOfOneCore ?? "—"}% | ${t.buyerListMs.start} → ${t.buyerListMs.end} ms | ${t.volumeAfter.req} | ${t.invariants.breaches} |`); }
  out.push("");
}

if (readTiers.length) {
  out.push("## القراءة على حجم كبير (PERF-READ)", "", "| القراءات | التزامن | الطلبات في القاعدة | طلبات أكبر مشترٍ | مشاريع أكبر مزوّد | ق/ث | الأخطاء | ذاكرة Node | معالج Node | معالج MySQL |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const t of readTiers) out.push(`| ${t.ops} | ${t.C} | ${t.volume.req} | ${t.accounts.buyerRequests} | ${t.accounts.providerProjects} | ${t.opsPerS} | ${t.errorRatePct}% | ${t.node.rssPeakMB} MB | ${t.node.cpuPctOfOneCore}% | ${t.mysql.cpuPctOfOneCore ?? "—"}% |`);
  out.push("", "| العملية | n | p50 | p95 | p99 | الأقصى |", "|---|---|---|---|---|---|");
  for (const t of readTiers) for (const [k, v] of Object.entries(t.latencyMs as Record<string, { n: number; p50: number; p95: number; p99: number; max: number }>)) out.push(`| ${k} | ${v.n} | ${v.p50} | ${v.p95} | ${v.p99} | ${v.max} |`);
  out.push("");
}
out.push("## مصفوفة الاختبار", "", "| المعرّف | القسم | نوع الطلب | طريقة المنافسة | الحساب والدور | الشروط المسبقة | الخطوات | النتيجة المتوقعة | النتيجة الفعلية | الحالة | الدليل | الخطورة | الملفات المسؤولة |", "|---|---|---|---|---|---|---|---|---|---|---|---|---|");
for (const r of rows) out.push(`| ${r.id} | ${r.section} | ${esc(r.requestType)} | ${esc(r.mode)} | ${esc(r.role)} | ${esc(r.pre)} | ${esc(r.steps.join("؛ "))} | ${esc(r.expected)} | ${esc(r.actual).slice(0, 600)} | ${LABEL[r.status]}${r.bug ? ` (${r.bug})` : ""} | ${esc(r.evidence)} | ${r.severity} | ${esc(r.files.join("، "))} |`);
out.push("");
writeFileSync(`${DIR}/REPORT-ar.md`, out.join("\n"));
writeFileSync(`${DIR}/matrix.json`, JSON.stringify(rows.map((r) => ({ id: r.id, section: r.section, requestType: r.requestType, mode: r.mode, role: r.role, pre: r.pre, steps: r.steps, expected: r.expected, actual: r.actual, status: r.status, evidence: r.evidence, severity: r.severity, files: r.files, bug: r.bug ?? null, gap: r.gap ?? null })), null, 2));
console.log(`report: ${all.total} cases · pass ${all.pass} · fail ${all.fail} · known bugs ${all.bug} · gaps ${all.gap} · not tested ${all.none} → ${pct(all.pass, all.total)}%`);
