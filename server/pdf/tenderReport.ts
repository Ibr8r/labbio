/**
 * Tender evaluation report (PDF and Excel): settings, committee and declarations, per-offer technical
 * scores by evaluator, prices where open, and the automatic ranking. Offers are named by alias only.
 */
import ExcelJS from "exceljs";
import { createDoc, docFooters, docHeader, finishDoc, type DocLocale } from "./doc";
import { drawKeyValue, drawParagraph, drawTable } from "./textLayout";
import type { TenderCriterion } from "../../shared/tender";
import { PARTICIPATION_INFO, STAGE_LABELS, type TenderParticipation, type TenderStage } from "../../shared/tender";

export type TenderReportInput = {
  locale: DocLocale;
  generatedAt: Date;
  generatedBy: string;
  request: { requestNo: string; title: string; currency: string; quotesDeadline: Date; budget: string | null };
  tender: { participation: TenderParticipation; stage: TenderStage; twoEnvelope: boolean; passScore: number; priceWeight: number; technicalClosedAt: Date | null; cancelReason: string | null };
  criteria: TenderCriterion[];
  committee: Array<{ userId: number; name: string; role: string; coiStatus: string; coiDeclaredAt: Date | null }>;
  offers: Array<{
    alias: string; status: string; total: number | null; priceSealed: boolean; technical: number | null; passed: boolean | null; priceScore: number | null; finalScore: number | null; rank: number;
    evaluations: Array<{ evaluatorUserId: number; total: number; scores: Record<string, number>; comment: string | null }>;
    bond: { status: string; amount: string | null; bankName: string; guaranteeNo: string } | null;
  }>;
  applications: { total: number; approved: number; rejected: number; pending: number };
  addenda: Array<{ seq: number; title: string; createdAt: Date; newDeadline: Date | null }>;
};

const T = {
  ar: {
    title: "تقرير تقييم المناقصة", request: "الطلب", participation: "طريقة المشاركة", stage: "المرحلة", envelopes: "الظروف", two: "ظرف فني ثم مالي", one: "ظرف واحد",
    pass: "الحد الأدنى الفني", weights: "الأوزان", technical: "الفني", price: "السعر", deadline: "موعد العروض", budget: "الميزانية", generated: "أُعدّ في", by: "بواسطة",
    committee: "لجنة التقييم والإفصاحات", name: "الاسم", role: "الدور", coi: "الإفصاح", declared: "تاريخ الإفصاح", ranking: "الترتيب والنتائج", rank: "الترتيب", offer: "العرض",
    techScore: "الدرجة الفنية", passed: "النتيجة الفنية", total: "السعر الإجمالي", priceScore: "درجة السعر", final: "النهائية", bond: "الضمان", sealed: "مغلق",
    yes: "اجتاز", no: "لم يجتز", pending: "—", byEvaluator: "الدرجات حسب المقيّم", criterion: "المعيار", weight: "الوزن", evaluator: "المقيّم", comment: "ملاحظة",
    applications: "التأهيل", addenda: "الملاحق", none: "لا يوجد", note: "الترتيب أداة مساعدة محسوبة بالأوزان المعلنة؛ قرار الترسية للشركة. العروض بأسماء مستعارة.",
    footer: "تقرير سري — لجنة التقييم فقط", provider: "مقدم خدمة", cancelled: "سبب الإلغاء",
    roles: { chair: "رئيس", member: "عضو", observer: "مراقب" } as Record<string, string>, coiS: { pending: "لم يُفصح", none: "لا تعارض", conflict: "تعارض" } as Record<string, string>,
    bondS: { submitted: "بانتظار المراجعة", accepted: "مقبول", rejected: "مرفوض", released: "مُفرج عنه" } as Record<string, string>,
  },
  en: {
    title: "Tender evaluation report", request: "Request", participation: "Participation", stage: "Stage", envelopes: "Envelopes", two: "Technical, then financial", one: "Single envelope",
    pass: "Technical pass score", weights: "Weights", technical: "Technical", price: "Price", deadline: "Offers deadline", budget: "Budget", generated: "Generated", by: "By",
    committee: "Evaluation committee and declarations", name: "Name", role: "Role", coi: "Declaration", declared: "Declared on", ranking: "Ranking and results", rank: "Rank", offer: "Offer",
    techScore: "Technical score", passed: "Technical result", total: "Total price", priceScore: "Price score", final: "Final", bond: "Bond", sealed: "Sealed",
    yes: "Passed", no: "Did not pass", pending: "—", byEvaluator: "Scores by evaluator", criterion: "Criterion", weight: "Weight", evaluator: "Evaluator", comment: "Comment",
    applications: "Qualification", addenda: "Addenda", none: "None", note: "The ranking is a calculated aid using the published weights; the award decision is the company's. Offers are shown by alias.",
    footer: "Confidential report — evaluation committee only", provider: "Provider", cancelled: "Cancellation reason",
    roles: { chair: "Chair", member: "Member", observer: "Observer" } as Record<string, string>, coiS: { pending: "Not declared", none: "No conflict", conflict: "Conflict" } as Record<string, string>,
    bondS: { submitted: "To review", accepted: "Accepted", rejected: "Rejected", released: "Released" } as Record<string, string>,
  },
};

const fmtDate = (d: Date | null | undefined, locale: DocLocale) => (d ? new Intl.DateTimeFormat(locale === "ar" ? "ar-AE-u-nu-latn" : "en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dubai" }).format(new Date(d)) : "—");
const money = (cur: string, v: number | string | null | undefined) => (v === null || v === undefined || v === "" ? "—" : `${cur} ${Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

function sortedOffers(input: TenderReportInput) {
  return [...input.offers].sort((a, b) => (a.rank || 999) - (b.rank || 999) || a.alias.localeCompare(b.alias));
}

export async function buildTenderReportPdf(input: TenderReportInput, brand = "LabiBid"): Promise<Buffer> {
  const { locale } = input;
  const t = T[locale];
  const ctx = createDoc({ locale, brandName: brand, meta: { title: `${t.title} ${input.request.requestNo}`, subject: input.request.title } });
  const { doc, font, rtl, width, left } = ctx;
  const align = rtl ? "right" : "left";
  let y = docHeader(ctx, {
    title: t.title, number: input.request.requestNo, subtitle: input.request.title,
    meta: [`${t.generated}: ${fmtDate(input.generatedAt, locale)}  ·  ${t.by}: ${input.generatedBy}`], confidentiality: t.footer,
  });
  const tn = input.tender;
  y = drawKeyValue(doc, left, y, width, [
    { label: t.participation, value: locale === "ar" ? PARTICIPATION_INFO[tn.participation].ar : PARTICIPATION_INFO[tn.participation].en },
    { label: t.stage, value: locale === "ar" ? STAGE_LABELS[tn.stage].ar : STAGE_LABELS[tn.stage].en },
    { label: t.envelopes, value: tn.twoEnvelope ? t.two : t.one },
    { label: t.pass, value: `${tn.passScore} / 100` },
    { label: t.weights, value: `${t.technical} ${100 - tn.priceWeight}% · ${t.price} ${tn.priceWeight}%` },
    { label: t.deadline, value: fmtDate(input.request.quotesDeadline, locale) },
    { label: t.applications, value: `${input.applications.approved} / ${input.applications.total}` },
    { label: t.budget, value: money(input.request.currency, input.request.budget) },
  ], { font, rtl }) + 6;
  if (tn.cancelReason) y = drawParagraph(doc, `${t.cancelled}: ${tn.cancelReason}`, left, y, width, { font, size: 9, color: "#B91C1C", align, rtl }).height + y + 4;

  const section = (label: string) => {
    if (y > doc.page.height - 120) { doc.addPage(); y = doc.page.margins.top; }
    y = drawParagraph(doc, label, left, y + 4, width, { font, size: 11, bold: true, color: "#10243D", align, rtl }).height + y + 6;
  };
  section(t.ranking);
  y = drawTable(doc, left, y, width, [
    { key: "rank", label: t.rank, width: 0.08, align: "center" },
    { key: "offer", label: t.offer, width: 0.18 },
    { key: "tech", label: t.techScore, width: 0.12, align: "end" },
    { key: "pass", label: t.passed, width: 0.13 },
    { key: "total", label: t.total, width: 0.19, align: "end" },
    { key: "ps", label: t.priceScore, width: 0.1, align: "end" },
    { key: "final", label: t.final, width: 0.1, align: "end" },
    { key: "bond", label: t.bond, width: 0.1 },
  ], sortedOffers(input).map((o) => [
    o.rank || "—", `${t.provider} ${o.alias}`, o.technical ?? "—", o.passed === null ? t.pending : o.passed ? t.yes : t.no,
    o.priceSealed ? t.sealed : money(input.request.currency, o.total), o.priceScore ?? "—", o.finalScore ?? "—", o.bond ? t.bondS[o.bond.status] ?? o.bond.status : "—",
  ]), { font, rtl, zebra: true, size: 8.5 }) + 6;
  y = drawParagraph(doc, t.note, left, y, width, { font, size: 8, color: "#64748B", align, rtl }).height + y + 4;

  section(t.committee);
  y = drawTable(doc, left, y, width, [
    { key: "n", label: t.name, width: 0.4 }, { key: "r", label: t.role, width: 0.18 }, { key: "c", label: t.coi, width: 0.18 }, { key: "d", label: t.declared, width: 0.24 },
  ], input.committee.map((m) => [m.name, t.roles[m.role] ?? m.role, t.coiS[m.coiStatus] ?? m.coiStatus, fmtDate(m.coiDeclaredAt, locale)]), { font, rtl, size: 8.5 }) + 6;

  section(t.byEvaluator);
  const names = new Map(input.committee.map((m) => [m.userId, m.name]));
  const critCols = input.criteria.map((c) => ({ key: c.key, label: `${locale === "ar" ? c.labelAr : c.labelEn} (${c.weight})`, width: 0.5 / Math.max(1, input.criteria.length), align: "end" as const }));
  const evalRows = sortedOffers(input).flatMap((o) => o.evaluations.map((e) => [`${t.provider} ${o.alias}`, names.get(e.evaluatorUserId) ?? `#${e.evaluatorUserId}`, ...input.criteria.map((c) => e.scores[c.key] ?? "—"), e.total]));
  if (evalRows.length) {
    y = drawTable(doc, left, y, width, [{ key: "o", label: t.offer, width: 0.18 }, { key: "e", label: t.evaluator, width: 0.2 }, ...critCols, { key: "t", label: t.technical, width: 0.12, align: "end" as const }], evalRows, { font, rtl, size: 8 }) + 6;
    const comments = sortedOffers(input).flatMap((o) => o.evaluations.filter((e) => e.comment).map((e) => `${t.provider} ${o.alias} · ${names.get(e.evaluatorUserId) ?? ""}: ${e.comment}`));
    for (const c of comments) y = drawParagraph(doc, c, left, y, width, { font, size: 8.5, color: "#18283B", align, rtl }).height + y + 2;
  } else y = drawParagraph(doc, t.none, left, y, width, { font, size: 9, color: "#64748B", align, rtl }).height + y;

  section(t.addenda);
  if (input.addenda.length) {
    y = drawTable(doc, left, y, width, [{ key: "s", label: "#", width: 0.08, align: "center" }, { key: "t", label: t.addenda, width: 0.56 }, { key: "d", label: t.generated, width: 0.18 }, { key: "n", label: t.deadline, width: 0.18 }],
      input.addenda.map((a) => [a.seq, a.title, fmtDate(a.createdAt, locale), a.newDeadline ? fmtDate(a.newDeadline, locale) : "—"]), { font, rtl, size: 8.5 });
  } else drawParagraph(doc, t.none, left, y, width, { font, size: 9, color: "#64748B", align, rtl });
  docFooters(ctx, t.footer);
  return finishDoc(doc);
}

export async function buildTenderReportXlsx(input: TenderReportInput, brand = "LabiBid"): Promise<Buffer> {
  const { locale } = input;
  const t = T[locale];
  const wb = new ExcelJS.Workbook();
  wb.creator = brand;
  wb.created = input.generatedAt;
  const rtl = locale === "ar";
  const head = (ws: ExcelJS.Worksheet) => {
    const r = ws.getRow(1);
    r.font = { bold: true, color: { argb: "FFFFFFFF" } };
    r.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF10243D" } };
    ws.views = [{ state: "frozen", ySplit: 1, rightToLeft: rtl }];
  };
  const summary = wb.addWorksheet(locale === "ar" ? "الملخص" : "Summary", { views: [{ rightToLeft: rtl }] });
  summary.columns = [{ header: t.title, key: "k", width: 32 }, { header: input.request.requestNo, key: "v", width: 60 }];
  head(summary);
  const tn = input.tender;
  const rows: Array<[string, string | number]> = [
    [t.request, input.request.title], [t.participation, locale === "ar" ? PARTICIPATION_INFO[tn.participation].ar : PARTICIPATION_INFO[tn.participation].en],
    [t.stage, locale === "ar" ? STAGE_LABELS[tn.stage].ar : STAGE_LABELS[tn.stage].en], [t.envelopes, tn.twoEnvelope ? t.two : t.one], [t.pass, tn.passScore],
    [`${t.weights} — ${t.technical}`, 100 - tn.priceWeight], [`${t.weights} — ${t.price}`, tn.priceWeight], [t.deadline, fmtDate(input.request.quotesDeadline, locale)],
    [t.applications, `${input.applications.approved} / ${input.applications.total}`], [t.generated, fmtDate(input.generatedAt, locale)], [t.by, input.generatedBy], ["", t.note],
  ];
  if (tn.cancelReason) rows.push([t.cancelled, tn.cancelReason]);
  for (const [k, v] of rows) summary.addRow({ k, v });

  const rank = wb.addWorksheet(locale === "ar" ? "الترتيب" : "Ranking", { views: [{ rightToLeft: rtl }] });
  rank.columns = [
    { header: t.rank, key: "rank", width: 8 }, { header: t.offer, key: "offer", width: 18 }, { header: t.techScore, key: "tech", width: 14 }, { header: t.passed, key: "pass", width: 14 },
    { header: `${t.total} (${input.request.currency})`, key: "total", width: 18, style: { numFmt: "#,##0.00" } }, { header: t.priceScore, key: "ps", width: 12 }, { header: t.final, key: "final", width: 12 },
    { header: t.bond, key: "bond", width: 16 },
  ];
  head(rank);
  for (const o of sortedOffers(input)) rank.addRow({ rank: o.rank || null, offer: `${t.provider} ${o.alias}`, tech: o.technical, pass: o.passed === null ? "" : o.passed ? t.yes : t.no, total: o.priceSealed ? t.sealed : o.total, ps: o.priceScore, final: o.finalScore, bond: o.bond ? t.bondS[o.bond.status] ?? o.bond.status : "" });

  const ev = wb.addWorksheet(locale === "ar" ? "الدرجات" : "Scores", { views: [{ rightToLeft: rtl }] });
  ev.columns = [{ header: t.offer, key: "o", width: 18 }, { header: t.evaluator, key: "e", width: 22 }, ...input.criteria.map((c) => ({ header: `${locale === "ar" ? c.labelAr : c.labelEn} (${c.weight})`, key: `c_${c.key}`, width: 16 })), { header: t.technical, key: "t", width: 12 }, { header: t.comment, key: "m", width: 40 }];
  head(ev);
  const names = new Map(input.committee.map((m) => [m.userId, m.name]));
  for (const o of sortedOffers(input)) for (const e of o.evaluations) ev.addRow({ o: `${t.provider} ${o.alias}`, e: names.get(e.evaluatorUserId) ?? `#${e.evaluatorUserId}`, ...Object.fromEntries(input.criteria.map((c) => [`c_${c.key}`, e.scores[c.key] ?? null])), t: e.total, m: e.comment ?? "" });

  const cm = wb.addWorksheet(locale === "ar" ? "اللجنة" : "Committee", { views: [{ rightToLeft: rtl }] });
  cm.columns = [{ header: t.name, key: "n", width: 28 }, { header: t.role, key: "r", width: 14 }, { header: t.coi, key: "c", width: 16 }, { header: t.declared, key: "d", width: 24 }];
  head(cm);
  for (const m of input.committee) cm.addRow({ n: m.name, r: t.roles[m.role] ?? m.role, c: t.coiS[m.coiStatus] ?? m.coiStatus, d: fmtDate(m.coiDeclaredAt, locale) });

  const ad = wb.addWorksheet(locale === "ar" ? "الملاحق" : "Addenda", { views: [{ rightToLeft: rtl }] });
  ad.columns = [{ header: "#", key: "s", width: 6 }, { header: t.addenda, key: "t", width: 50 }, { header: t.generated, key: "d", width: 24 }, { header: t.deadline, key: "n", width: 24 }];
  head(ad);
  for (const a of input.addenda) ad.addRow({ s: a.seq, t: a.title, d: fmtDate(a.createdAt, locale), n: a.newDeadline ? fmtDate(a.newDeadline, locale) : "" });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
