#!/usr/bin/env node
/**
 * WF-N6 — read-only report of older transactions that the request-status bug touched.
 * It runs SELECT statements only, inside a READ ONLY transaction: no status, award, contract or invoice is changed (owner rule).
 * Usage: DATABASE_URL=mysql://... node scripts/wf-n6-affected.mjs [> report.md]
 * Output: Markdown with counts and reference numbers only (no names, emails, addresses or offer amounts).
 *
 * What each section finds (see docs/roadmap/wf-n6-design-ar.md §2 and §3.2):
 *  N6-A  request moved on to in_progress / awarded / completed / disputed while mandatory lines are still not awarded
 *        and partial award is allowed → under the approved rule its status should be partially_awarded.
 *  N6-B  the same leftover lines on a request that does not allow partial award (data that should not exist: listed for review).
 *  N6-C  completed requests with leftover mandatory lines (closed before every line was settled).
 *  N6-D  disputed requests with more than one live part (a dispute on one part stopped the whole request).
 *  N6-E  closed requests that still have a live award (award.cancel of one part closed the request while another part lives).
 *  N6-F  in_progress / completed requests with cancelled and live parts side by side (information: checks the completed rule).
 */
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is required"); process.exit(1); }
const conn = await mysql.createConnection({ uri: url, decimalNumbers: false });
await conn.query("SET SESSION TRANSACTION READ ONLY");
await conn.query("START TRANSACTION READ ONLY");
const q = async (sql) => (await conn.query(sql))[0];

// per request: leftover mandatory / optional lines, live and cancelled parts, live awards, offers still open for a decision
const PER_REQUEST = `
  SELECT r.id, r.requestNo AS ref, r.status, r.competitionMode AS mode, r.requestType AS type, r.allowPartialAward AS partialAllowed,
    (SELECT COUNT(*) FROM request_items i WHERE i.requestId = r.id AND i.isMandatory = 1) AS mandatoryLines,
    (SELECT COUNT(*) FROM request_items i WHERE i.requestId = r.id AND i.isMandatory = 1 AND COALESCE(i.awardedQuantity, 0) < i.quantity) AS leftMandatory,
    (SELECT COUNT(*) FROM request_items i WHERE i.requestId = r.id AND i.isMandatory = 0 AND COALESCE(i.awardedQuantity, 0) < i.quantity) AS leftOptional,
    (SELECT COUNT(*) FROM projects p WHERE p.requestId = r.id AND p.status <> 'cancelled') AS liveParts,
    (SELECT COUNT(*) FROM projects p WHERE p.requestId = r.id AND p.status = 'cancelled') AS cancelledParts,
    (SELECT COUNT(*) FROM projects p WHERE p.requestId = r.id AND p.status = 'in_progress') AS partsRunning,
    (SELECT COUNT(*) FROM projects p WHERE p.requestId = r.id AND p.status = 'completed') AS partsCompleted,
    (SELECT COUNT(*) FROM projects p WHERE p.requestId = r.id AND p.status = 'disputed') AS partsDisputed,
    (SELECT COUNT(*) FROM awards a WHERE a.requestId = r.id AND a.status = 'active') AS liveAwards,
    (SELECT COUNT(*) FROM awards a WHERE a.requestId = r.id AND a.status = 'cancelled') AS cancelledAwards,
    (SELECT COUNT(*) FROM quotations x WHERE x.requestId = r.id AND x.status IN ('submitted','revised','shortlisted')) AS openOffers,
    r.updatedAt
  FROM service_requests r`;
const all = await q(`SELECT * FROM (${PER_REQUEST}) t WHERE t.liveAwards > 0 OR t.cancelledAwards > 0 OR t.liveParts > 0 OR t.cancelledParts > 0 ORDER BY t.updatedAt`);
const n = (v) => Number(v ?? 0);
const after = ["in_progress", "awarded", "completed", "disputed"];

const sections = [
  ["N6-A", "بنود إلزامية باقية والطلب تجاوز «مرسّى جزئياً»", "حسب القاعدة المعتمدة تكون حالته partially_awarded. التصحيح لا يعيد فتح استقبال العروض؛ يسمح فقط بترسية الباقي من العروض الحية.",
    all.filter((r) => after.includes(r.status) && n(r.partialAllowed) === 1 && n(r.leftMandatory) > 0)],
  ["N6-B", "بنود باقية في طلب لا يسمح بالترسية الجزئية", "بيانات غير متوقعة: الترسية في هذه الطلبات كلها أو لا شيء. تُراجع يدوياً قبل أي قرار.",
    all.filter((r) => after.includes(r.status) && n(r.partialAllowed) === 0 && n(r.leftMandatory) > 0)],
  ["N6-C", "طلبات «مكتملة» ببنود إلزامية لم تُحسم", "اكتمل الطلب لأن الأجزاء الموجودة اكتملت (deals.ts:809)، والبنود الباقية لم تُرسَ ولم تُنهَ.",
    all.filter((r) => r.status === "completed" && n(r.leftMandatory) > 0)],
  ["N6-D", "نزاع على جزء أوقف طلباً بأكثر من جزء", "disputes.ts:100 نقل الطلب كله إلى disputed. حسب التصميم يبقى النزاع على الجزء وحده.",
    all.filter((r) => r.status === "disputed" && n(r.liveParts) > 1)],
  ["N6-E", "طلبات «مغلقة» ولها ترسية حية", "award.cancel (deals.ts:346) أغلق الطلب رغم بقاء جزء حي.",
    all.filter((r) => r.status === "closed" && n(r.liveAwards) > 0)],
  ["N6-F", "أجزاء ملغاة وأجزاء حية في الطلب نفسه", "للعلم: يتحقق من أن الملغى لا يُحسب في «مكتمل» ولا يمنعه.",
    all.filter((r) => ["in_progress", "completed"].includes(r.status) && n(r.cancelledParts) > 0 && n(r.liveParts) > 0)],
];

const cols = ["ref", "status", "mode", "type", "mandatoryLines", "leftMandatory", "leftOptional", "liveParts", "partsRunning", "partsCompleted", "partsDisputed", "cancelledParts", "liveAwards", "cancelledAwards", "openOffers"];
const byStatus = await q(`SELECT status, COUNT(*) AS c FROM service_requests GROUP BY status ORDER BY c DESC`);
const [dbName] = (await q("SELECT DATABASE() AS d")).map((r) => r.d);
await conn.query("ROLLBACK"); await conn.end();

const out = [];
out.push(`# WF-N6 — تقرير المعاملات القديمة المتأثرة (قراءة فقط)`, "");
out.push(`- قاعدة البيانات: \`${dbName}\` — ${new Date().toISOString()}`);
out.push(`- نُفِّذت عبارات SELECT فقط داخل معاملة READ ONLY، ثم ROLLBACK. لم يتغير أي سجل.`);
out.push(`- طلبات لها ترسية أو جزء (حي أو ملغى): ${all.length}.`);
out.push(`- الحالات: ${byStatus.map((r) => `${r.status} ${r.c}`).join("، ")}.`, "");
out.push(`| القسم | الوصف | العدد |`, `|---|---|---|`);
for (const [id, title, , rows] of sections) out.push(`| ${id} | ${title} | ${rows.length} |`);
out.push("");
for (const [id, title, why, rows] of sections) {
  out.push(`## ${id}: ${title}`, "", why, "");
  if (!rows.length) { out.push("لا شيء.", ""); continue; }
  out.push(`| ${cols.join(" | ")} |`, `|${cols.map(() => "---").join("|")}|`);
  for (const r of rows) out.push(`| ${cols.map((c) => String(r[c] ?? "")).join(" | ")} |`);
  out.push("");
}
console.log(out.join("\n"));
