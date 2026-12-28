#!/usr/bin/env node
/**
 * Read-only report of transactions recorded before the R1 finance engine fixes (P3, P17, F1, F2, F3).
 * It only runs SELECT statements: signed contracts and issued invoices are never changed (owner rule).
 * Usage: DATABASE_URL=mysql://... node scripts/finance-legacy-report.mjs [> report.md]
 * Output: Markdown with counts and record numbers only (no names, emails or amounts of other parties' offers).
 */
import mysql from "mysql2/promise";

const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL is required"); process.exit(1); }
const conn = await mysql.createConnection({ uri: url, decimalNumbers: false });
await conn.query("SET SESSION TRANSACTION READ ONLY");
await conn.query("START TRANSACTION READ ONLY");

const q = async (sql) => (await conn.query(sql))[0];
const sections = [];
const section = (id, title, why, rows, cols) => sections.push({ id, title, why, rows, cols });

// P17: inclusive offers with a taxed fee — the stored grandTotal counted the fee's VAT twice
section("P17", "عروض شاملة الضريبة فيها رسوم نقل/تركيب", "الإجمالي المحفوظ أضاف ضريبة الرسوم مرتين؛ الفرق = ضريبة الرسوم.",
  await q(`SELECT q.quoteNo AS ref, q.status, q.transportFee, q.installationFee, q.taxTotal, q.grandTotal,
      ROUND(q.grandTotal - (q.subtotal + q.transportFee + q.installationFee + q.taxTotal - (q.taxTotal - COALESCE((SELECT SUM(i.taxAmount) FROM quotation_items i WHERE i.quotationId = q.id), 0))), 2) AS overstatement
    FROM quotations q WHERE q.taxInclusive = 1 AND (q.transportFee > 0 OR q.installationFee > 0)
      AND q.taxTotal > COALESCE((SELECT SUM(i.taxAmount) FROM quotation_items i WHERE i.quotationId = q.id), 0)
      AND q.grandTotal > q.subtotal + q.transportFee + q.installationFee + COALESCE((SELECT SUM(i.taxAmount) FROM quotation_items i WHERE i.quotationId = q.id), 0)
    ORDER BY q.createdAt`), ["ref", "status", "transportFee", "installationFee", "taxTotal", "grandTotal", "overstatement"]);

// P3: awards of inclusive (non-auction) offers on linked lines — the award re-added VAT on top of inclusive prices
section("P3", "ترسيات من عروض شاملة الضريبة", "بنود الطلب المرتبطة حُسبت كأن السعر قبل الضريبة فأضيفت الضريبة فوقه.",
  await q(`SELECT a.awardNo AS ref, a.status, q.quoteNo, q.grandTotal AS offerTotal, a.amount AS awardAmount,
      ROUND(a.amount - q.grandTotal, 2) AS difference, c.contractNo, c.status AS contractStatus
    FROM awards a JOIN quotations q ON q.id = a.quotationId JOIN service_requests r ON r.id = a.requestId
    LEFT JOIN contracts c ON c.awardId = a.id
    WHERE q.taxInclusive = 1 AND r.competitionMode <> 'auction' AND JSON_EXTRACT(c.snapshot, '$.partial') = false AND a.amount <> q.grandTotal ORDER BY a.createdAt`),
  ["ref", "status", "quoteNo", "offerTotal", "awardAmount", "difference", "contractNo", "contractStatus"]);

// F1: invoices on contracts whose offer was 0% or had mixed rates — split at a single (platform) rate
section("F1", "فواتير على عقود بنسبة 0% أو بنسب مختلطة", "قُسمت الفاتورة بنسبة واحدة (نسبة المنصة عند غياب نسبة العرض).",
  await q(`SELECT inv.invoiceNo AS ref, inv.status, inv.total, inv.taxTotal, c.contractNo,
      (SELECT GROUP_CONCAT(DISTINCT ROUND(i.taxRatePct, 2) ORDER BY i.taxRatePct) FROM quotation_items i WHERE i.quotationId = a.quotationId) AS offerRates
    FROM invoices inv JOIN contracts c ON c.id = inv.contractId JOIN awards a ON a.id = c.awardId JOIN service_requests r ON r.id = a.requestId
    WHERE inv.type IN ('invoice','payment_claim') AND r.competitionMode <> 'auction'
      AND ((SELECT COUNT(DISTINCT i.taxRatePct) FROM quotation_items i WHERE i.quotationId = a.quotationId) > 1
        OR ((SELECT MAX(i.taxRatePct) FROM quotation_items i WHERE i.quotationId = a.quotationId) = 0 AND inv.taxTotal > 0))
    ORDER BY inv.createdAt`), ["ref", "status", "total", "taxTotal", "contractNo", "offerRates"]);

// F2: invoices on auction contracts with VAT — the standard rate was assumed for a bid given before VAT
section("F2", "فواتير على عقود مزادات احتُسبت فيها ضريبة", "العطاء معلن قبل الضريبة ولم تُجمع نسبة؛ افتُرضت النسبة القياسية داخل المبلغ.",
  await q(`SELECT inv.invoiceNo AS ref, inv.status, inv.total, inv.taxTotal, c.contractNo
    FROM invoices inv JOIN contracts c ON c.id = inv.contractId JOIN awards a ON a.id = c.awardId JOIN service_requests r ON r.id = a.requestId
    WHERE r.competitionMode = 'auction' AND inv.type IN ('invoice','payment_claim') AND inv.taxTotal > 0 ORDER BY inv.createdAt`),
  ["ref", "status", "total", "taxTotal", "contractNo"]);

// F3: auction award lines recorded at zero
section("F3", "بنود ترسية مزادات مسجلة بسعر صفر", "سُجلت بنود الترسية بسعر 0 رغم أن قيمة الترسية هي العطاء.",
  await q(`SELECT a.awardNo AS ref, a.amount, COUNT(ai.id) AS zeroLines
    FROM awards a JOIN service_requests r ON r.id = a.requestId JOIN award_items ai ON ai.awardId = a.id
    WHERE r.competitionMode = 'auction' AND ai.unitPrice = 0 GROUP BY a.id, a.awardNo, a.amount ORDER BY a.createdAt`), ["ref", "amount", "zeroLines"]);

await conn.query("ROLLBACK");
await conn.end();

const out = [`# تقرير المعاملات المالية السابقة المتأثرة (قراءة فقط)`, "", `أُنشئ: ${new Date().toISOString()} — لم يُعدَّل أي سجل. العقود الموقعة والفواتير الصادرة تبقى كما هي؛ أي تصحيح يكون بإشعار دائن أو أمر تغيير بقرار من المالك.`, ""];
for (const s of sections) {
  out.push(`## ${s.id} — ${s.title} (${s.rows.length})`, "", s.why, "");
  if (!s.rows.length) { out.push("لا توجد سجلات.", ""); continue; }
  out.push(`| ${s.cols.join(" | ")} |`, `| ${s.cols.map(() => "---").join(" | ")} |`);
  for (const r of s.rows.slice(0, 200)) out.push(`| ${s.cols.map((c) => String(r[c] ?? "—")).join(" | ")} |`);
  if (s.rows.length > 200) out.push("", `… و${s.rows.length - 200} سجلاً آخر.`);
  out.push("");
}
console.log(out.join("\n"));
