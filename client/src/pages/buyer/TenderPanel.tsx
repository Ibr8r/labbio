import { useBuyerBase } from "@/pages/shared/common";
import { useMemo, useState } from "react";
import { Link } from "wouter";
import { ArrowRight, Ban, CheckCircle2, ClipboardCheck, FileSpreadsheet, FileText, Gavel, Landmark, Megaphone, Plus, RotateCcw, Scale, ShieldAlert, ShieldCheck, Trash2, Users, XCircle } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime, fromLocalInput, toLocalInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import { fileUrl } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog, EmptyState, ErrorState, Field, Money, Note, Num, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { DEFAULT_PASS_SCORE, DEFAULT_PRICE_WEIGHT, DEFAULT_TECHNICAL_CRITERIA, PARTICIPATION_INFO, STAGE_LABELS, TENDER_PARTICIPATION, type TenderCriterion, type TenderParticipation, type TenderStage } from "@shared/tender";

type Req = { id: string; status: string; quotesDeadline: Date | string; buyerOrgId: string | null; currency: string };

const STAGES: TenderStage[] = ["setup", "prequal", "bidding", "technical", "financial", "concluded"];

/** Stage path of a tender: where it stands now. */
export function TenderStages({ stage, twoEnvelope, prequal }: { stage: TenderStage; twoEnvelope: boolean; prequal: boolean }) {
  const { L } = useI18n();
  const list = STAGES.filter((s) => (s !== "prequal" || prequal) && (s !== "technical" || twoEnvelope));
  if (stage === "cancelled") return <Tag tone="red"><Ban className="size-3.5" aria-hidden />{L(STAGE_LABELS.cancelled.ar, STAGE_LABELS.cancelled.en)}</Tag>;
  const at = list.indexOf(stage);
  return (
    <ol className="flex flex-wrap items-center gap-1.5" data-testid="tender-stages" data-stage={stage}>
      {list.map((s, i) => (
        <li key={s} className={cn("rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset", i < at ? "bg-teal/10 text-teal-800 ring-teal/30 dark:text-teal-300" : i === at ? "bg-teal text-white ring-teal" : "bg-muted text-muted-foreground ring-border")}>
          {L(STAGE_LABELS[s].ar, STAGE_LABELS[s].en)}
        </li>
      ))}
    </ol>
  );
}

export default function TenderPanel({ request }: { request: Req }) {
  const buyerBase = useBuyerBase();
  const { t, L } = useI18n();
  const q = trpc.tender.forRequest.useQuery({ requestId: request.id });
  if (q.isLoading) return <div className="p-6"><Spinner /></div>;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data!;
  if (!data.tender) {
    if (!data.eligible) return <Note tone="info" title={L("المناقصات للشركات فقط", "Tenders are for companies only")}>{L("أنشئ الطلب من حساب شركتك لتديره كمناقصة رسمية.", "Create the request from your company account to run it as a formal tender.")}</Note>;
    if (request.status !== "draft") return <Note tone="info">{L("يمكن تحويل الطلب إلى مناقصة وهو مسودة فقط.", "A request can become a tender only while it is a draft.")}</Note>;
    if (!data.canManage) return <Note tone="info">{L("إعداد المناقصة يحتاج المالك أو المدير أو مسؤول المشتريات.", "Setting up a tender needs the owner, a manager or procurement.")}</Note>;
    return <TenderSettings request={request} initial={null} onSaved={() => void q.refetch()} />;
  }
  const tn = data.tender;
  const me = data.me;
  const counts = data.counts!;
  return (
    <div className="space-y-5" data-testid="tender-panel">
      <div className="surface space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2"><Landmark className="size-5 text-teal" aria-hidden /><p className="font-semibold">{L("مناقصة شركة", "Company tender")}</p><Tag tone="teal">{L(PARTICIPATION_INFO[tn.participation].ar, PARTICIPATION_INFO[tn.participation].en)}</Tag>{tn.twoEnvelope && <Tag tone="gold">{L("ظرفان: فني ثم مالي", "Two envelopes: technical then financial")}</Tag>}</div>
          {tn.retenderOfRequestId && <Link href={`${buyerBase}/requests/${tn.retenderOfRequestId}?tab=tender`} className="text-xs text-teal underline">{L("إعادة طرح لمناقصة سابقة", "Re-tender of an earlier tender")}</Link>}
        </div>
        <TenderStages stage={tn.stage} twoEnvelope={tn.twoEnvelope} prequal={tn.participation === "prequal"} />
        <div className="grid gap-2 text-sm sm:grid-cols-3">
          {tn.prequalDeadline && <p><span className="text-muted-foreground">{L("نهاية التأهيل: ", "Prequalification closes: ")}</span><span className="num">{fmtDateTime(tn.prequalDeadline, L("ar", "en") as "ar" | "en")}</span></p>}
          <p><span className="text-muted-foreground">{L("نهاية العروض: ", "Offers close: ")}</span><span className="num">{fmtDateTime(tn.quotesDeadline, L("ar", "en") as "ar" | "en")}</span></p>
          {tn.bidBondRequired && <p><span className="text-muted-foreground">{L("ضمان العطاء: ", "Bid bond: ")}</span><Money value={tn.bidBondAmount} currency={tn.currency} /></p>}
        </div>
        {tn.cancelledAt && <Note tone="warn" title={L("أُلغيت المناقصة", "Tender cancelled")}>{tn.cancelReason}</Note>}
      </div>

      {tn.stage === "setup" && request.status === "draft" && data.canManage && (
        <>
          <TenderSettings request={request} initial={tn} onSaved={() => void q.refetch()} />
          <Note tone="success" title={L("الخطوة التالية: المراجعة والنشر", "Next: review and publish")}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{L("راجع البنود والمواعيد ثم انشر المناقصة. بعد النشر تصبح الإعدادات ثابتة، وأي تغيير يكون بملحق رسمي.", "Check the items and dates, then publish the tender. After publishing the settings are fixed; any change is an official addendum.")}</span>
              <Button size="sm" asChild><Link href={`${buyerBase}/requests/${request.id}/edit?publish=1`} data-testid="tender-publish">{L("مراجعة ونشر المناقصة", "Review & publish the tender")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>
            </div>
          </Note>
        </>
      )}
      {tn.stage === "setup" && request.status !== "draft" && <Note tone="info">{L("المناقصة بانتظار موافقة الشركة قبل النشر.", "The tender is awaiting company approval before publishing.")}</Note>}

      {tn.stage !== "setup" && (tn.committeeEnabled || tn.coiRequired) && <CoiCard requestId={request.id} me={me ?? null} committee={tn.committeeEnabled} onDone={() => void q.refetch()} />}
      {tn.stage !== "setup" && <Applications requestId={request.id} canManage={data.canManage} open={["prequal", "bidding"].includes(tn.stage)} pending={counts.applicationsPending} participation={tn.participation} />}
      {tn.stage !== "setup" && tn.addendaEnabled && <Addenda requestId={request.id} canIssue={data.canManage && ["prequal", "bidding"].includes(tn.stage) && !tn.cancelledAt} deadline={tn.quotesDeadline} />}
      {tn.stage !== "setup" && <Committee requestId={request.id} canManage={data.canManage && !tn.technicalClosedAt && !["concluded", "cancelled"].includes(tn.stage)} />}
      {["technical", "financial", "concluded"].includes(tn.stage) && <EvaluationBoard requestId={request.id} canManage={data.canManage} currency={tn.currency} bondRequired={tn.bidBondRequired} />}
      {tn.stage !== "setup" && data.canManage && <CancelRetender requestId={request.id} stage={tn.stage} status={request.status} />}
      <p className="text-xs text-muted-foreground">{L("كل خطوة في المناقصة (التأهيل، الملاحق، الإفصاحات، الدرجات، الإغلاق) تُسجَّل في سجل التدقيق.", "Every tender step (qualification, addenda, declarations, scores, closing) is recorded in the audit log.")}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ settings */

type Initial = {
  participation: TenderParticipation; prequalDeadline: Date | string | null; requirements: { minExperienceYears?: number | null; minAnnualTurnover?: string | null; minProjectValue?: string | null; emirates?: string[]; certifications?: string[]; documents?: Array<{ key: string; labelAr: string; labelEn: string }>; notes?: string | null };
  twoEnvelope: boolean; technicalPassScore: number; technicalCriteria: TenderCriterion[]; priceWeight: number; committeeEnabled: boolean; coiRequired: boolean; addendaEnabled: boolean; bidBondRequired: boolean; bidBondAmount: string | null; bidBondValidityDays: number | null;
} | null;

export function TenderSettings({ request, initial, onSaved }: { request: Req; initial: Initial; onSaved: () => void }) {
  const { t, L, locale } = useI18n();
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 60_000 });
  const emirates = (regions.data ?? []).filter((r) => r.kind === "emirate");
  const [participation, setParticipation] = useState<TenderParticipation>(initial?.participation ?? "prequal");
  const [prequalDeadline, setPrequalDeadline] = useState(() => toLocalInput(initial?.prequalDeadline ?? new Date(Math.min(new Date(request.quotesDeadline).getTime() - 86400_000, Date.now() + 5 * 86400_000))));
  const rq = initial?.requirements ?? {};
  const [minExp, setMinExp] = useState(rq.minExperienceYears != null ? String(rq.minExperienceYears) : "");
  const [minTurnover, setMinTurnover] = useState(rq.minAnnualTurnover ?? "");
  const [minProject, setMinProject] = useState(rq.minProjectValue ?? "");
  const [ems, setEms] = useState<string[]>(rq.emirates ?? []);
  const [certs, setCerts] = useState((rq.certifications ?? []).join("، "));
  const [docs, setDocs] = useState(rq.documents ?? [{ key: "trade_license", labelAr: "الرخصة التجارية", labelEn: "Trade licence" }]);
  const [notes, setNotes] = useState(rq.notes ?? "");
  const [twoEnvelope, setTwoEnvelope] = useState(initial?.twoEnvelope ?? true);
  const [passScore, setPassScore] = useState(String(initial?.technicalPassScore ?? DEFAULT_PASS_SCORE));
  const [criteria, setCriteria] = useState<TenderCriterion[]>(initial?.technicalCriteria ?? DEFAULT_TECHNICAL_CRITERIA);
  const [priceWeight, setPriceWeight] = useState(String(initial?.priceWeight ?? DEFAULT_PRICE_WEIGHT));
  const [committee, setCommittee] = useState(initial?.committeeEnabled ?? true);
  const [coi, setCoi] = useState(initial?.coiRequired ?? true);
  const [addenda, setAddenda] = useState(initial?.addendaEnabled ?? true);
  const [bond, setBond] = useState(initial?.bidBondRequired ?? false);
  const [bondAmount, setBondAmount] = useState(initial?.bidBondAmount ? String(Number(initial.bidBondAmount)) : "");
  const [bondDays, setBondDays] = useState(String(initial?.bidBondValidityDays ?? 90));
  const cfgUtils = trpc.useUtils();
  const save = trpc.tender.configure.useMutation({ onSuccess: () => { toast.success(L("حُفظت إعدادات المناقصة.", "Tender settings saved.")); void cfgUtils.request.get.invalidate({ id: request.id }); onSaved(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const wSum = criteria.reduce((s, c) => s + (Number(c.weight) || 0), 0);
  const num = (v: string) => (v.trim() === "" ? null : v.trim());
  function submit() {
    const cert = certs.split(/[,،\n]/).map((x) => x.trim()).filter((x) => x.length >= 2);
    save.mutate({
      requestId: request.id, participation, prequalDeadline: participation === "prequal" ? fromLocalInput(prequalDeadline) ?? null : null,
      requirements: { minExperienceYears: minExp ? Number(minExp) : null, minAnnualTurnover: num(minTurnover), minProjectValue: num(minProject), emirates: ems, certifications: cert, documents: docs.filter((d) => d.labelAr.trim() && d.labelEn.trim()), notes: notes.trim() || null },
      twoEnvelope, technicalPassScore: Number(passScore) || 0, technicalCriteria: criteria.map((c) => ({ ...c, weight: Number(c.weight) || 0 })), priceWeight: Number(priceWeight) || 0,
      committeeEnabled: committee, coiRequired: coi, addendaEnabled: addenda, bidBondRequired: bond, bidBondAmount: bond ? num(bondAmount) : null, bidBondValidityDays: bond ? Number(bondDays) || null : null,
    });
  }
  const toggle = (label: string, hint: string, value: boolean, set: (v: boolean) => void, id: string) => (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-border p-3">
      <label htmlFor={id} className="cursor-pointer"><span className="block text-sm font-medium">{label}</span><span className="block text-xs text-muted-foreground">{hint}</span></label>
      <Switch id={id} checked={value} onCheckedChange={set} data-testid={id} />
    </div>
  );
  return (
    <Section title={initial ? L("إعدادات المناقصة", "Tender settings") : L("أدِر هذا الطلب كمناقصة رسمية", "Run this request as a formal tender")} description={L("للمشاريع الكبيرة: تأهيل مسبق، ملاحق رسمية، لجنة تقييم، ظرف فني ومالي، وضمان عطاء. كل خيار اختياري.", "For large projects: prequalification, official addenda, an evaluation committee, technical and financial envelopes, and a bid bond. Every option is optional.")}>
      <div className="space-y-6" data-testid="tender-settings">
        <div>
          <p className="mb-2 text-sm font-semibold">{L("طريقة المشاركة", "Participation")}</p>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup">
            {TENDER_PARTICIPATION.map((p) => (
              <button key={p} type="button" role="radio" aria-checked={participation === p} data-testid={`participation-${p}`} onClick={() => setParticipation(p)} className={cn("rounded-lg border p-3 text-start transition", participation === p ? "border-teal bg-teal/5 ring-1 ring-teal" : "border-border hover:border-teal/50")}>
                <span className="flex items-center gap-2 text-sm font-semibold">{L(PARTICIPATION_INFO[p].ar, PARTICIPATION_INFO[p].en)}{p === "prequal" && <Tag tone="teal">{L("موصى به", "Recommended")}</Tag>}</span>
                <span className="mt-1 block text-xs text-muted-foreground">{L(PARTICIPATION_INFO[p].hintAr, PARTICIPATION_INFO[p].hintEn)}</span>
              </button>
            ))}
          </div>
          {participation === "prequal" && <Field className="mt-3 max-w-xs" label={L("آخر موعد لطلبات التأهيل", "Prequalification deadline")} required hint={L("قبل موعد العروض", "Before the offers deadline")}><Input type="datetime-local" dir="ltr" value={prequalDeadline} onChange={(e) => setPrequalDeadline(e.target.value)} data-testid="prequal-deadline" /></Field>}
          {participation === "invite" && <p className="mt-2 text-xs text-muted-foreground">{L("اختر المزوّدين المدعوّين في خطوة «المنافسة» عند المراجعة والنشر. يمكنك دعوة من تعاملت معهم أو من أهّلتهم في مناقصات سابقة.", "Choose the invited providers in the «Competition» step when you review and publish. You can invite providers you worked with or qualified in earlier tenders.")}</p>}
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold">{L("شروط الأهلية", "Eligibility requirements")}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={L("أقل سنوات خبرة", "Minimum years of experience")}><Input inputMode="numeric" dir="ltr" value={minExp} onChange={(e) => setMinExp(e.target.value.replace(/\D/g, "").slice(0, 2))} data-testid="req-min-exp" /></Field>
            <Field label={L("أقل حجم أعمال سنوي (درهم)", "Minimum annual turnover (AED)")}><Input inputMode="decimal" dir="ltr" value={minTurnover} onChange={(e) => setMinTurnover(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
            <Field label={L("أقل قيمة مشروع منفّذ (درهم)", "Minimum completed project value (AED)")}><Input inputMode="decimal" dir="ltr" value={minProject} onChange={(e) => setMinProject(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
          </div>
          <Field className="mt-3" label={L("التغطية الجغرافية المطلوبة", "Required geographic coverage")}>
            <div className="flex flex-wrap gap-1.5">{emirates.map((e) => { const on = ems.includes(e.code); return <button key={e.code} type="button" aria-pressed={on} onClick={() => setEms(on ? ems.filter((x) => x !== e.code) : [...ems, e.code])} className={cn("rounded-full px-3 py-1 text-xs ring-1 ring-inset", on ? "bg-teal text-white ring-teal" : "ring-border hover:ring-teal/50")}>{locale === "ar" ? e.nameAr : e.nameEn}</button>; })}</div>
          </Field>
          <Field className="mt-3" label={L("الشهادات المطلوبة", "Required certifications")} hint={L("افصل بينها بفاصلة، مثل: ISO 9001، ISO 45001", "Separate with commas, e.g. ISO 9001, ISO 45001")}><Input value={certs} onChange={(e) => setCerts(e.target.value)} maxLength={600} /></Field>
          <div className="mt-3 space-y-2">
            <p className="text-sm font-medium">{L("المستندات المطلوبة", "Required documents")}</p>
            {docs.map((d, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <Input aria-label={L("اسم المستند بالعربية", "Document name in Arabic")} placeholder={L("بالعربية", "In Arabic")} value={d.labelAr} onChange={(e) => setDocs(docs.map((x, j) => (j === i ? { ...x, labelAr: e.target.value } : x)))} maxLength={120} />
                <Input aria-label={L("اسم المستند بالإنجليزية", "Document name in English")} placeholder={L("بالإنجليزية", "In English")} dir="ltr" value={d.labelEn} onChange={(e) => setDocs(docs.map((x, j) => (j === i ? { ...x, labelEn: e.target.value } : x)))} maxLength={120} />
                <Button variant="ghost" size="icon" aria-label={L("حذف المستند", "Remove document")} onClick={() => setDocs(docs.filter((_, j) => j !== i))}><Trash2 className="size-4" aria-hidden /></Button>
              </div>
            ))}
            {docs.length < 12 && <Button variant="outline" size="sm" onClick={() => setDocs([...docs, { key: `doc_${Date.now().toString(36)}`, labelAr: "", labelEn: "" }])}><Plus className="size-4" aria-hidden />{L("مستند", "Document")}</Button>}
          </div>
          <Field className="mt-3" label={L("ملاحظات للمتقدّمين", "Notes for applicants")}><Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold">{L("التقييم", "Evaluation")}</p>
          <div className="grid gap-2 sm:grid-cols-2">
            {toggle(L("ظرف فني ثم ظرف مالي", "Technical envelope, then financial"), L("تُقيَّم العروض فنياً أولاً، ولا تُفتح أسعار إلا من اجتاز الحد الأدنى.", "Offers are scored technically first; prices open only for offers that pass."), twoEnvelope, setTwoEnvelope, "opt-two-envelope")}
            {toggle(L("لجنة تقييم", "Evaluation committee"), L("لا يرى العروض ولا يقيّمها إلا أعضاء اللجنة.", "Only committee members see and score the offers."), committee, setCommittee, "opt-committee")}
            {toggle(L("إفصاح عن تعارض المصالح", "Conflict-of-interest declarations"), L("كل من يطّلع على العروض يُفصح أولاً.", "Everyone who views offers declares first."), coi, setCoi, "opt-coi")}
            {toggle(L("ملاحق رسمية", "Official addenda"), L("أي توضيح أو تغيير يصدر كملحق، ويقرّ به كل مزوّد قبل التقديم.", "Any clarification or change is an addendum each bidder acknowledges before submitting."), addenda, setAddenda, "opt-addenda")}
            {toggle(L("ضمان عطاء (بيانات فقط)", "Bid bond (record only)"), L("يسجّل المزوّد بيانات الضمان البنكي ونسخته. لا تحتفظ المنصة بأي مبالغ.", "Bidders record their bank guarantee and a copy. The platform holds no money."), bond, setBond, "opt-bond")}
          </div>
          {bond && <div className="mt-3 grid gap-3 sm:grid-cols-2"><Field label={L("مبلغ الضمان", "Bond amount")} required><Input inputMode="decimal" dir="ltr" value={bondAmount} onChange={(e) => setBondAmount(e.target.value.replace(/[^\d.]/g, ""))} data-testid="bond-amount" /></Field><Field label={L("صلاحية بعد موعد العروض (يوم)", "Validity after the offers deadline (days)")}><Input inputMode="numeric" dir="ltr" value={bondDays} onChange={(e) => setBondDays(e.target.value.replace(/\D/g, "").slice(0, 3))} /></Field></div>}
          <div className="mt-4 space-y-2">
            <p className="text-sm font-medium">{L("المعايير الفنية وأوزانها", "Technical criteria and weights")} <span className="num text-xs text-muted-foreground">({L("المجموع", "total")} {wSum})</span></p>
            {criteria.map((c, i) => (
              <div key={c.key} className="grid gap-2 sm:grid-cols-[1fr_1fr_90px_auto]">
                <Input aria-label={L("المعيار بالعربية", "Criterion in Arabic")} value={c.labelAr} onChange={(e) => setCriteria(criteria.map((x, j) => (j === i ? { ...x, labelAr: e.target.value } : x)))} maxLength={120} />
                <Input aria-label={L("المعيار بالإنجليزية", "Criterion in English")} dir="ltr" value={c.labelEn} onChange={(e) => setCriteria(criteria.map((x, j) => (j === i ? { ...x, labelEn: e.target.value } : x)))} maxLength={120} />
                <Input aria-label={L("الوزن", "Weight")} inputMode="numeric" dir="ltr" value={String(c.weight)} onChange={(e) => setCriteria(criteria.map((x, j) => (j === i ? { ...x, weight: Number(e.target.value.replace(/\D/g, "").slice(0, 3)) || 0 } : x)))} />
                <Button variant="ghost" size="icon" aria-label={L("حذف المعيار", "Remove criterion")} disabled={criteria.length <= 1} onClick={() => setCriteria(criteria.filter((_, j) => j !== i))}><Trash2 className="size-4" aria-hidden /></Button>
              </div>
            ))}
            {criteria.length < 12 && <Button variant="outline" size="sm" onClick={() => setCriteria([...criteria, { key: `c_${Date.now().toString(36)}`, labelAr: "", labelEn: "", weight: 10 }])}><Plus className="size-4" aria-hidden />{L("معيار", "Criterion")}</Button>}
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label={L("الحد الأدنى للنجاح الفني (من 100)", "Technical pass score (of 100)")}><Input inputMode="numeric" dir="ltr" value={passScore} onChange={(e) => setPassScore(e.target.value.replace(/\D/g, "").slice(0, 3))} /></Field>
            <Field label={L("وزن السعر في النتيجة النهائية (%)", "Weight of price in the final score (%)")} hint={L(`الفني ${Math.max(0, 100 - (Number(priceWeight) || 0))}% · السعر ${Number(priceWeight) || 0}%`, `Technical ${Math.max(0, 100 - (Number(priceWeight) || 0))}% · price ${Number(priceWeight) || 0}%`)}><Input inputMode="numeric" dir="ltr" value={priceWeight} onChange={(e) => setPriceWeight(e.target.value.replace(/\D/g, "").slice(0, 3))} data-testid="price-weight" /></Field>
          </div>
        </div>
        <div className="flex justify-end"><Button onClick={submit} disabled={save.isPending} data-testid="tender-save">{save.isPending && <Spinner />}{initial ? L("حفظ الإعدادات", "Save settings") : L("تحويل إلى مناقصة", "Make it a tender")}</Button></div>
      </div>
    </Section>
  );
}

/* ------------------------------------------------------------------ conflict of interest */

function CoiCard({ requestId, me, committee, onDone }: { requestId: string; me: { role: string; coiStatus: string } | null; committee: boolean; onDone: () => void }) {
  const { t, L } = useI18n();
  const [conflict, setConflict] = useState<"none" | "conflict">("none");
  const [note, setNote] = useState("");
  const [ok, setOk] = useState(false);
  const coiUtils = trpc.useUtils();
  const declare = trpc.tender.declareCoi.useMutation({ onSuccess: () => { toast.success(L("سُجّل إفصاحك.", "Your declaration is recorded.")); void coiUtils.tender.invalidate(); void coiUtils.quote.invalidate(); onDone(); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (me && me.coiStatus === "none") return <Note tone="success" title={L("أفصحت: لا تعارض مصالح", "Declared: no conflict of interest")}>{me.role === "chair" ? L("أنت رئيس لجنة التقييم.", "You chair the evaluation committee.") : me.role === "observer" ? L("أنت مراقب: ترى العروض دون تقييم.", "You are an observer: you see offers without scoring.") : L("أنت عضو في لجنة التقييم.", "You are on the evaluation committee.")}</Note>;
  if (me && me.coiStatus === "conflict") return <Note tone="warn" title={L("أفصحت عن تعارض مصالح", "You declared a conflict of interest")}>{L("لن ترى عروض هذه المناقصة ولن تقيّمها.", "You will not see or score the offers of this tender.")}</Note>;
  if (!me && committee) return <Note tone="privacy" title={L("للجنة التقييم فقط", "Evaluation committee only")}>{L("عروض هذه المناقصة يراها أعضاء لجنة التقييم فقط.", "Only the evaluation committee sees the offers of this tender.")}</Note>;
  return (
    <Section title={<span className="flex items-center gap-2"><ShieldAlert className="size-4 text-amber-600" aria-hidden />{L("إفصاح عن تعارض المصالح", "Conflict-of-interest declaration")}</span>} description={L("قبل الاطلاع على العروض: هل لك أو لأحد أقاربك مصلحة مع أي مزوّد قد يشارك؟", "Before viewing offers: do you or a relative have an interest in any provider that may take part?")}>
      <div className="space-y-3" data-testid="coi-card">
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant={conflict === "none" ? "default" : "outline"} size="sm" onClick={() => setConflict("none")} data-testid="coi-none">{L("لا يوجد تعارض", "No conflict")}</Button>
          <Button type="button" variant={conflict === "conflict" ? "default" : "outline"} size="sm" onClick={() => setConflict("conflict")}>{L("يوجد تعارض", "There is a conflict")}</Button>
        </div>
        {conflict === "conflict" && <Field label={L("صف التعارض", "Describe the conflict")} required><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} /></Field>}
        <label className="flex items-start gap-2 text-sm"><Checkbox checked={ok} onCheckedChange={(v) => setOk(v === true)} data-testid="coi-confirm" />{L("أقرّ بصحة هذا الإفصاح، وأتعهد بالإبلاغ عن أي تعارض يطرأ لاحقاً.", "I confirm this declaration and will report any conflict that arises later.")}</label>
        <Button size="sm" disabled={!ok || declare.isPending} onClick={() => declare.mutate({ requestId, conflict: conflict === "conflict", note: note.trim() || undefined, confirm: true })} data-testid="coi-submit">{declare.isPending && <Spinner />}{L("تسجيل الإفصاح", "Record declaration")}</Button>
      </div>
    </Section>
  );
}

/* ------------------------------------------------------------------ applications */

const CHECK_LABELS: Record<string, [string, string]> = {
  experience: ["سنوات الخبرة", "Years of experience"], turnover: ["حجم الأعمال السنوي", "Annual turnover"], projectValue: ["قيمة أكبر مشروع", "Largest project value"],
  emirates: ["التغطية الجغرافية", "Geographic coverage"], certifications: ["الشهادات", "Certifications"],
};
export function checkLabel(key: string, L: (ar: string, en: string) => string, docs?: Array<{ key: string; labelAr: string; labelEn: string }>) {
  if (key.startsWith("doc:")) { const d = docs?.find((x) => x.key === key.slice(4)); return d ? L(d.labelAr, d.labelEn) : L("مستند مطلوب", "Required document"); }
  const l = CHECK_LABELS[key];
  return l ? L(l[0], l[1]) : key;
}

function Applications({ requestId, canManage, open, pending, participation }: { requestId: string; canManage: boolean; open: boolean; pending: number; participation: string }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const apps = trpc.tender.applications.useQuery({ requestId });
  const info = trpc.tender.forRequest.useQuery({ requestId });
  const [reject, setReject] = useState<{ id: string; note: string } | null>(null);
  const decide = trpc.tender.decideApplication.useMutation({ onSuccess: () => { setReject(null); void utils.tender.applications.invalidate({ requestId }); void utils.tender.forRequest.invalidate({ requestId }); toast.success(L("سُجّل القرار وأُبلغ المتقدّم.", "Decision recorded and the applicant told.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const docs = info.data?.tender?.requirements.documents;
  return (
    <Section title={<span className="flex items-center gap-2"><ClipboardCheck className="size-4 text-teal" aria-hidden />{participation === "prequal" ? L("طلبات التأهيل", "Prequalification applications") : L("إقرارات الأهلية", "Eligibility declarations")}{pending > 0 && <Tag tone="amber">{pending} {L("بانتظار القرار", "awaiting decision")}</Tag>}</span>} description={participation === "prequal" ? L("المتقدّمون مرقّمون؛ مستنداتهم قد تكشف هويتهم لك، لكن عروضهم تبقى بأسماء مستعارة ولا تُربط بطلبات التأهيل.", "Applicants are numbered; their documents may identify them to you, but their offers keep aliases and are not linked to applications.") : L("من يستوفي كل الشروط يُقبل تلقائياً؛ الباقي ينتظر قرارك.", "Declarations meeting every requirement are accepted automatically; the rest await your decision.")}>
      {apps.isLoading ? <Spinner /> : apps.error ? <ErrorState error={apps.error} onRetry={() => void apps.refetch()} /> : !apps.data?.length ? <EmptyState title={L("لا طلبات بعد", "No applications yet")} hint={L("يصل إشعار عند كل طلب جديد.", "You get a notification for each new application.")} /> : (
        <ul className="space-y-3" data-testid="tender-applications">
          {apps.data.map((a) => (
            <li key={a.id} className="rounded-lg border border-border p-3" data-testid="tender-application" data-status={a.status}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2"><p className="font-semibold">{locale === "ar" ? a.labelAr : a.label}</p>
                  <Tag tone={a.status === "approved" ? "green" : a.status === "rejected" ? "red" : a.status === "withdrawn" ? "neutral" : "amber"}>{{ submitted: L("بانتظار القرار", "Awaiting decision"), approved: a.autoApproved ? L("مقبول تلقائياً", "Accepted automatically") : L("مؤهَّل", "Qualified"), rejected: L("غير مؤهَّل", "Not qualified"), withdrawn: L("انسحب", "Withdrew") }[a.status]}</Tag>
                  {a.profile.verification === "verified" && <Tag tone="teal"><ShieldCheck className="size-3" aria-hidden />{L("موثّق", "Verified")}</Tag>}
                  {a.coiConflict && <Tag tone="red">{L("أفصح عن تعارض", "Declared a conflict")}</Tag>}
                </div>
                <span className="num text-xs text-muted-foreground">{fmtDateTime(a.submittedAt, locale)}</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">{a.checks.map((c) => <Tag key={c.key} tone={c.ok ? "green" : "red"}>{c.ok ? <CheckCircle2 className="size-3" aria-hidden /> : <XCircle className="size-3" aria-hidden />}{checkLabel(c.key, L, docs)}{c.given && !c.key.startsWith("doc:") ? <span className="num">: {c.given}</span> : null}</Tag>)}</div>
              <div className="mt-2 grid gap-1 text-xs text-muted-foreground sm:grid-cols-3">
                <span>{L("خبرة المنصة: ", "Platform record: ")}<Num>{a.profile.completedCount}</Num> {L("مشروع", "projects")}{a.profile.rating != null && <> · ★ <Num>{a.profile.rating}</Num></>}</span>
                {a.answers?.largestProjectValue && <span>{L("أكبر مشروع: ", "Largest project: ")}<Money value={a.answers.largestProjectValue} /></span>}
                {a.answers?.certifications?.length ? <span>{a.answers.certifications.join("، ")}</span> : null}
              </div>
              {a.answers?.notes && <p className="mt-2 whitespace-pre-wrap text-sm">{a.answers.notes}</p>}
              {a.coiNote && <p className="mt-1 text-sm text-red-700 dark:text-red-400">{a.coiNote}</p>}
              {a.documents.length > 0 && <ul className="mt-2 flex flex-wrap gap-2">{a.documents.map((d) => d.attachment && <li key={d.attachment.id}><a href={fileUrl(d.attachment.id)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-teal underline"><FileText className="size-3.5" aria-hidden />{checkLabel(`doc:${d.key}`, L, docs)}</a></li>)}</ul>}
              {a.decisionNote && <p className="mt-2 text-xs text-muted-foreground">{L("ملاحظة القرار: ", "Decision note: ")}{a.decisionNote}</p>}
              {canManage && open && ["submitted", "approved", "rejected"].includes(a.status) && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {a.status !== "approved" && <Button size="sm" onClick={() => decide.mutate({ applicationId: a.id, decision: "approved" })} disabled={decide.isPending} data-testid="app-approve">{L("تأهيل", "Qualify")}</Button>}
                  {a.status !== "rejected" && <Button size="sm" variant="outline" onClick={() => setReject({ id: a.id, note: "" })} data-testid="app-reject">{L("عدم التأهيل", "Do not qualify")}</Button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={!!reject} onOpenChange={(o) => { if (!o) setReject(null); }} pending={decide.isPending} destructive title={L("عدم تأهيل المتقدّم؟", "Do not qualify this applicant?")} description={L("يصل السبب إلى المتقدّم. يمكنك تأهيله لاحقاً ما دامت المناقصة مفتوحة.", "The reason is sent to the applicant. You can qualify them later while the tender is open.")} confirmLabel={L("تأكيد", "Confirm")} confirmDisabled={!reject || reject.note.trim().length < 3} onConfirm={() => { if (reject) decide.mutate({ applicationId: reject.id, decision: "rejected", note: reject.note.trim() }); }}>
        <Field label={L("السبب", "Reason")} required><Textarea rows={3} value={reject?.note ?? ""} onChange={(e) => setReject((r) => (r ? { ...r, note: e.target.value } : r))} maxLength={1000} /></Field>
      </ConfirmDialog>
    </Section>
  );
}

/* ------------------------------------------------------------------ addenda */

function Addenda({ requestId, canIssue, deadline }: { requestId: string; canIssue: boolean; deadline: Date | string }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const list = trpc.tender.addenda.useQuery({ requestId });
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [extend, setExtend] = useState("");
  const issue = trpc.tender.issueAddendum.useMutation({ onSuccess: () => { setOpen(false); setTitle(""); setBody(""); setExtend(""); void utils.tender.addenda.invalidate({ requestId }); void utils.tender.forRequest.invalidate({ requestId }); void utils.request.get.invalidate({ id: requestId }); toast.success(L("صدر الملحق وأُبلغ المشاركون.", "Addendum issued and participants told.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  return (
    <Section title={<span className="flex items-center gap-2"><Megaphone className="size-4 text-teal" aria-hidden />{L("الملاحق الرسمية", "Official addenda")}</span>} description={L("كل ملحق يُبلَّغ لكل المشاركين ويُقرّون به قبل التقديم. العروض المقدَّمة قبله تحتاج تأكيداً جديداً.", "Each addendum goes to every participant, who acknowledges it before submitting. Offers sent before it must be confirmed again.")} actions={canIssue && <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="addendum-new"><Plus className="size-4" aria-hidden />{L("إصدار ملحق", "Issue addendum")}</Button>}>
      {list.isLoading ? <Spinner /> : !list.data?.length ? <p className="text-sm text-muted-foreground">{L("لا ملاحق.", "No addenda.")}</p> : (
        <ol className="space-y-3">{list.data.map((a) => (
          <li key={a.id} className="rounded-lg border border-border p-3" data-testid="addendum">
            <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">{L("ملحق", "Addendum")} <Num>{a.seq}</Num>: {a.title}</p><span className="num text-xs text-muted-foreground">{fmtDateTime(a.createdAt, locale)}</span></div>
            <p className="mt-1 whitespace-pre-wrap text-sm">{a.body}</p>
            {a.newDeadline && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{L("مُدّد موعد العروض إلى ", "Offers deadline extended to ")}<span className="num">{fmtDateTime(a.newDeadline, locale)}</span></p>}
            {a.acks !== undefined && <p className="mt-1 text-xs text-muted-foreground">{L("أقرّ به ", "Acknowledged by ")}<Num>{a.acks}</Num> {L("من", "of")} <Num>{a.participants}</Num></p>}
          </li>
        ))}</ol>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>{L("إصدار ملحق رسمي", "Issue an official addendum")}</DialogTitle></DialogHeader>
          <div className="space-y-3">
            <Field label={L("العنوان", "Title")} required><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} data-testid="addendum-title" /></Field>
            <Field label={L("النص", "Text")} required><Textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} maxLength={8000} data-testid="addendum-body" /></Field>
            <Field label={L("تمديد موعد العروض (اختياري)", "Extend the offers deadline (optional)")} hint={<>{L("الموعد الحالي: ", "Current: ")}<span className="num">{fmtDateTime(deadline, locale)}</span></>}><Input type="datetime-local" dir="ltr" value={extend} onChange={(e) => setExtend(e.target.value)} /></Field>
          </div>
          <DialogFooter><Button variant="ghost" onClick={() => setOpen(false)}>{t("a.cancel")}</Button><Button disabled={issue.isPending || title.trim().length < 3 || body.trim().length < 10} onClick={() => issue.mutate({ requestId, title: title.trim(), body: body.trim(), newDeadline: fromLocalInput(extend) })} data-testid="addendum-issue">{issue.isPending && <Spinner />}{L("إصدار", "Issue")}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}

/* ------------------------------------------------------------------ committee */

function Committee({ requestId, canManage }: { requestId: string; canManage: boolean }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const board = trpc.tender.board.useQuery({ requestId }, { retry: false });
  const options = trpc.tender.memberOptions.useQuery({ requestId }, { enabled: canManage });
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<"member" | "observer" | "chair">("member");
  const set = trpc.tender.setMember.useMutation({ onSuccess: () => { setUserId(""); void utils.tender.board.invalidate({ requestId }); void utils.tender.forRequest.invalidate({ requestId }); toast.success(L("حُدّثت اللجنة.", "Committee updated.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const members = board.data && "committee" in board.data ? board.data.committee : null;
  const roleLabel = (r: string) => ({ chair: L("رئيس", "Chair"), member: L("عضو", "Member"), observer: L("مراقب", "Observer") }[r] ?? r);
  const coiLabel = (s: string) => ({ pending: L("لم يُفصح بعد", "Not declared yet"), none: L("لا تعارض", "No conflict"), conflict: L("تعارض", "Conflict") }[s] ?? s);
  return (
    <Section title={<span className="flex items-center gap-2"><Users className="size-4 text-teal" aria-hidden />{L("لجنة التقييم", "Evaluation committee")}</span>} description={L("الأعضاء يقيّمون فنياً، والمراقبون يطّلعون فقط. الرئيس يغلق التقييم الفني.", "Members score technically; observers only view. The chair closes the technical evaluation.")}>
      {members ? (
        <ul className="divide-y divide-border">{members.map((m) => (
          <li key={m.userId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span className="font-medium">{m.name}</span><span className="flex items-center gap-2"><Tag tone={m.role === "chair" ? "teal" : "neutral"}>{roleLabel(m.role)}</Tag><Tag tone={m.coiStatus === "none" ? "green" : m.coiStatus === "conflict" ? "red" : "amber"}>{coiLabel(m.coiStatus)}</Tag>{canManage && <Button variant="ghost" size="icon" aria-label={L("إزالة", "Remove")} onClick={() => set.mutate({ requestId, userId: m.userId, role: null })}><Trash2 className="size-4" aria-hidden /></Button>}</span></li>
        ))}</ul>
      ) : <p className="text-sm text-muted-foreground">{L("تظهر قائمة اللجنة لمن أفصح من أعضائها.", "The committee list shows to members who declared.")}</p>}
      {canManage && options.data && (
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_140px_auto]">
          <SimpleSelect value={userId} onChange={setUserId} placeholder={L("اختر عضواً من الشركة", "Choose a company member")} ariaLabel={L("العضو", "Member")} options={options.data.filter((o) => !members?.some((m) => m.userId === o.userId)).map((o) => ({ value: String(o.userId), label: `${o.name} · ${o.orgRole}` }))} />
          <SimpleSelect value={role} onChange={(v) => setRole(v as "member" | "observer" | "chair")} ariaLabel={L("الدور", "Role")} options={[{ value: "member", label: roleLabel("member") }, { value: "observer", label: roleLabel("observer") }, { value: "chair", label: roleLabel("chair") }]} />
          <Button size="sm" disabled={!userId || set.isPending} onClick={() => set.mutate({ requestId, userId: Number(userId), role })}><Plus className="size-4" aria-hidden />{L("إضافة", "Add")}</Button>
        </div>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ evaluation */

function EvaluationBoard({ requestId, canManage, currency, bondRequired }: { requestId: string; canManage: boolean; currency: string; bondRequired: boolean }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const board = trpc.tender.board.useQuery({ requestId }, { retry: false });
  const [scoring, setScoring] = useState<string | null>(null);
  const [closeOpen, setCloseOpen] = useState(false);
  const [bondDecision, setBondDecision] = useState<{ quotationId: string; decision: "accepted" | "rejected"; note: string } | null>(null);
  const refresh = () => { void utils.tender.board.invalidate({ requestId }); void utils.quote.compare.invalidate({ requestId }); void utils.quote.forBuyer.invalidate({ requestId }); void utils.tender.forRequest.invalidate({ requestId }); };
  const close = trpc.tender.closeTechnical.useMutation({ onSuccess: (r) => { setCloseOpen(false); refresh(); toast.success(L(`أُغلق التقييم الفني: اجتاز ${r.passed} ولم يجتز ${r.failed}.`, `Technical evaluation closed: ${r.passed} passed, ${r.failed} did not.`)); }, onError: (e) => toast.error(errMsg(e, t)) });
  const review = trpc.tender.reviewBond.useMutation({ onSuccess: () => { setBondDecision(null); refresh(); toast.success(L("سُجّل قرار الضمان.", "Bond decision recorded.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (board.isLoading) return <Spinner />;
  if (board.error) return <Note tone="privacy" title={L("التقييم", "Evaluation")}>{/COI|COMMITTEE|conflict/i.test(board.error.message) ? L("أفصح عن تعارض المصالح أعلاه لترى العروض وتقيّمها.", "Declare conflicts of interest above to see and score the offers.") : errMsg(board.error, t)}</Note>;
  const b = board.data!;
  if (!b.open) return <Note tone="info">{L("تُفتح العروض بعد الموعد النهائي.", "Offers open after the deadline.")} <Num>{b.count}</Num> {L("عرض مختوم.", "sealed offer(s).")}</Note>;
  const scoringOffer = b.offers.find((o) => o.id === scoring) ?? null;
  return (
    <Section title={<span className="flex items-center gap-2"><Scale className="size-4 text-teal" aria-hidden />{L("لوحة التقييم والمقارنة", "Evaluation and comparison board")}</span>} description={b.twoEnvelope && !b.technicalClosedAt ? L(`المرحلة الفنية: الأسعار مغلقة. الحد الأدنى للنجاح ${b.passScore} من 100.`, `Technical stage: prices are closed. Pass score ${b.passScore} of 100.`) : L(`الترتيب التلقائي: الفني ${100 - b.priceWeight}% والسعر ${b.priceWeight}%. السعر = أقل سعر ÷ السعر × 100.`, `Automatic ranking: technical ${100 - b.priceWeight}% and price ${b.priceWeight}%. Price score = lowest price ÷ price × 100.`)}
      actions={<>
        <Button size="sm" variant="outline" asChild><a href={`/api/tender/${requestId}/report.pdf?locale=${locale}`} target="_blank" rel="noopener noreferrer" data-testid="report-pdf"><FileText className="size-4" aria-hidden />PDF</a></Button>
        <Button size="sm" variant="outline" asChild><a href={`/api/tender/${requestId}/report.xlsx?locale=${locale}`} data-testid="report-xlsx"><FileSpreadsheet className="size-4" aria-hidden />Excel</a></Button>
        {b.twoEnvelope && !b.technicalClosedAt && b.canClose && <Button size="sm" onClick={() => setCloseOpen(true)} data-testid="close-technical"><Gavel className="size-4" aria-hidden />{L("إغلاق التقييم الفني وفتح الأسعار", "Close technical stage and open prices")}</Button>}
      </>}>
      {!b.offers.length ? <EmptyState title={L("لا عروض", "No offers")} /> : (
        <div className="scroll-x">
          <table className="w-full min-w-[720px] text-sm" data-testid="tender-board">
            <thead><tr className="border-b border-border text-start text-xs text-muted-foreground"><th className="p-2 text-start">{L("الترتيب", "Rank")}</th><th className="p-2 text-start">{L("العرض", "Offer")}</th><th className="p-2 text-start">{L("الفني", "Technical")}</th><th className="p-2 text-start">{L("السعر", "Price")}</th><th className="p-2 text-start">{L("درجة السعر", "Price score")}</th><th className="p-2 text-start">{L("النهائي", "Final")}</th>{bondRequired && <th className="p-2 text-start">{L("الضمان", "Bond")}</th>}<th className="p-2" /></tr></thead>
            <tbody>
              {[...b.offers].sort((x, y) => (x.rank || 999) - (y.rank || 999)).map((o) => (
                <tr key={o.id} className="border-b border-border/60" data-testid="board-row" data-rank={o.rank}>
                  <td className="p-2 num font-semibold">{o.rank ? o.rank : "—"}</td>
                  <td className="p-2"><span className="font-medium">{L(`مقدم خدمة ${o.alias}`, `Provider ${o.alias}`)}</span>{o.needsReconfirmation && <Tag tone="amber" className="ms-1">{L("بانتظار تأكيد بعد ملحق", "Awaiting confirmation after addendum")}</Tag>}{o.status === "accepted" && <Tag tone="green" className="ms-1">{L("مُرسى", "Awarded")}</Tag>}</td>
                  <td className="p-2"><span className="num">{o.technical ?? "—"}</span>{o.passed === true && <CheckCircle2 className="ms-1 inline size-3.5 text-emerald-600" aria-label={L("اجتاز", "Passed")} />}{o.passed === false && <XCircle className="ms-1 inline size-3.5 text-red-600" aria-label={L("لم يجتز", "Did not pass")} />}<span className="block text-[11px] text-muted-foreground"><Num>{o.evaluations.length}</Num> {L("مقيّم", "evaluator(s)")}</span></td>
                  <td className="p-2">{o.priceSealed ? <Tag>{L("مغلق", "Sealed")}</Tag> : <Money value={o.total} currency={o.currency ?? currency} />}</td>
                  <td className="p-2 num">{o.priceScore ?? "—"}</td>
                  <td className="p-2 num font-semibold">{o.finalScore ?? "—"}</td>
                  {bondRequired && <td className="p-2">{o.bond ? <div className="space-y-1"><Tag tone={o.bond.status === "accepted" ? "green" : o.bond.status === "rejected" ? "red" : "amber"}>{{ submitted: L("بانتظار المراجعة", "To review"), accepted: L("مقبول", "Accepted"), rejected: L("مرفوض", "Rejected"), released: L("مُفرج عنه", "Released") }[o.bond.status]}</Tag><p className="text-[11px] text-muted-foreground"><Money value={o.bond.amount} currency={o.bond.currency} /> · {o.bond.bankName} · <span className="num">{o.bond.guaranteeNo}</span></p>{o.bond.attachmentId && <a className="text-[11px] text-teal underline" href={fileUrl(o.bond.attachmentId)} target="_blank" rel="noopener noreferrer">{L("نسخة الضمان", "Guarantee copy")}</a>}{canManage && o.bond.status === "submitted" && <div className="flex gap-1"><Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => review.mutate({ requestId, quotationId: o.id, decision: "accepted" })} data-testid="bond-accept">{L("قبول", "Accept")}</Button><Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setBondDecision({ quotationId: o.id, decision: "rejected", note: "" })}>{L("رفض", "Reject")}</Button></div>}</div> : <span className="text-xs text-muted-foreground">—</span>}</td>}
                  <td className="p-2 text-end">{b.canScore && ["submitted", "revised", "shortlisted"].includes(o.status) && <Button size="sm" variant={o.myScores ? "outline" : "default"} onClick={() => setScoring(o.id)} data-testid="score-open">{o.myScores ? L("تعديل درجاتي", "Edit my scores") : L("تقييم", "Score")}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Note tone="legal" className="mt-3">{L("الترتيب أداة مساعدة محسوبة بالأوزان التي حددتها؛ قرار الترسية لشركتك. افتح تبويب «العروض» لتفاصيل كل عرض والترسية.", "The ranking is a calculated aid using the weights you set; the award decision is your company's. Open the «Offers» tab for each offer's details and the award.")}</Note>
      {scoringOffer && <ScoreDialog offer={scoringOffer} criteria={b.criteria} onClose={() => setScoring(null)} onSaved={() => { setScoring(null); refresh(); }} />}
      <ConfirmDialog open={closeOpen} onOpenChange={setCloseOpen} pending={close.isPending} title={L("إغلاق التقييم الفني؟", "Close the technical evaluation?")} description={L(`تُجمَّد الدرجات. العروض دون ${b.passScore} تُستبعد ولا تُفتح أسعارها، وتُفتح أسعار البقية. يُبلَّغ كل مزوّد بالنتيجة.`, `Scores are frozen. Offers below ${b.passScore} are set aside and their prices stay closed; the rest open. Each provider is told the result.`)} confirmLabel={L("إغلاق وفتح الأسعار", "Close and open prices")} onConfirm={() => close.mutate({ requestId, confirm: true })} />
      <ConfirmDialog open={!!bondDecision} onOpenChange={(o) => { if (!o) setBondDecision(null); }} pending={review.isPending} destructive title={L("رفض الضمان؟", "Reject the bond?")} confirmLabel={L("رفض", "Reject")} confirmDisabled={!bondDecision || bondDecision.note.trim().length < 3} onConfirm={() => { if (bondDecision) review.mutate({ requestId, quotationId: bondDecision.quotationId, decision: "rejected", note: bondDecision.note.trim() }); }}>
        <Field label={L("السبب", "Reason")} required><Textarea rows={2} value={bondDecision?.note ?? ""} onChange={(e) => setBondDecision((x) => (x ? { ...x, note: e.target.value } : x))} maxLength={600} /></Field>
      </ConfirmDialog>
    </Section>
  );
}

function ScoreDialog({ offer, criteria, onClose, onSaved }: { offer: { id: string; alias: string; myScores: Record<string, number> | null; myComment: string | null }; criteria: TenderCriterion[]; onClose: () => void; onSaved: () => void }) {
  const { t, L } = useI18n();
  const [scores, setScores] = useState<Record<string, string>>(() => Object.fromEntries(criteria.map((c) => [c.key, offer.myScores?.[c.key] != null ? String(offer.myScores[c.key]) : ""])));
  const [comment, setComment] = useState(offer.myComment ?? "");
  const score = trpc.tender.score.useMutation({ onSuccess: (r) => { toast.success(L(`سُجّلت درجاتك: ${r.total}`, `Your scores are saved: ${r.total}`)); onSaved(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const wSum = criteria.reduce((s, c) => s + c.weight, 0) || 1;
  const total = useMemo(() => Math.round((criteria.reduce((s, c) => s + c.weight * Math.min(100, Math.max(0, Number(scores[c.key]) || 0)), 0) / wSum) * 10) / 10, [criteria, scores, wSum]);
  const complete = criteria.every((c) => scores[c.key] !== "" && Number(scores[c.key]) >= 0 && Number(scores[c.key]) <= 100);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{L(`تقييم فني: مقدم خدمة ${offer.alias}`, `Technical scoring: Provider ${offer.alias}`)}</DialogTitle></DialogHeader>
        <div className="space-y-3" data-testid="score-dialog">
          {criteria.map((c) => (
            <Field key={c.key} label={<span>{L(c.labelAr, c.labelEn)} <span className="num text-xs text-muted-foreground">({L("الوزن", "weight")} {c.weight})</span></span>}>
              <Input inputMode="numeric" dir="ltr" value={scores[c.key]} onChange={(e) => setScores({ ...scores, [c.key]: e.target.value.replace(/\D/g, "").slice(0, 3) })} placeholder="0–100" data-testid={`score-${c.key}`} />
            </Field>
          ))}
          <Field label={L("ملاحظة (اختيارية)", "Comment (optional)")}><Textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} /></Field>
          <p className="text-sm">{L("الدرجة الموزونة: ", "Weighted score: ")}<span className="num font-semibold">{total}</span></p>
        </div>
        <DialogFooter><Button variant="ghost" onClick={onClose}>{t("a.cancel")}</Button><Button disabled={!complete || score.isPending} onClick={() => score.mutate({ quotationId: offer.id, scores: Object.fromEntries(criteria.map((c) => [c.key, Number(scores[c.key])])), comment: comment.trim() || undefined })} data-testid="score-save">{score.isPending && <Spinner />}{L("حفظ الدرجات", "Save scores")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ cancel / re-tender */

function CancelRetender({ requestId, stage, status }: { requestId: string; stage: TenderStage; status: string }) {
  const buyerBase = useBuyerBase();
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const cancel = trpc.tender.cancel.useMutation({ onSuccess: () => { setOpen(false); void utils.request.get.invalidate({ id: requestId }); void utils.tender.forRequest.invalidate({ requestId }); toast.success(L("أُلغيت المناقصة وأُبلغ المشاركون.", "Tender cancelled and participants told.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const retender = trpc.tender.retender.useMutation({ onSuccess: (r) => { void utils.request.mine.invalidate(); toast.success(L("أُنشئت مسودة إعادة الطرح بالإعدادات نفسها.", "A re-tender draft was created with the same settings.")); window.location.assign(`${buyerBase}/requests/${r.id}?tab=tender`); }, onError: (e) => toast.error(errMsg(e, t)) });
  const canCancel = !["concluded", "cancelled"].includes(stage);
  const canRetender = stage === "cancelled" || ["no_award", "expired"].includes(status);
  if (!canCancel && !canRetender) return null;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {canRetender && <Button variant="outline" size="sm" onClick={() => retender.mutate({ requestId })} disabled={retender.isPending} data-testid="tender-retender">{retender.isPending ? <Spinner /> : <RotateCcw className="size-4" aria-hidden />}{L("إعادة طرح المناقصة", "Re-tender")}</Button>}
      {canCancel && <Button variant="ghost" size="sm" onClick={() => setOpen(true)} data-testid="tender-cancel"><Ban className="size-4" aria-hidden />{L("إلغاء المناقصة", "Cancel tender")}</Button>}
      <ConfirmDialog open={open} onOpenChange={setOpen} pending={cancel.isPending} destructive title={L("إلغاء المناقصة؟", "Cancel the tender?")} description={L("تُغلق العروض، ويُبلَّغ كل المتقدّمين والمزوّدين بالسبب، وتُسجَّل الضمانات كمُفرج عنها. يمكنك إعادة طرحها بعد الإلغاء.", "Offers close, every applicant and bidder is told the reason, and bonds are marked released. You can re-tender after cancelling.")} confirmLabel={L("تأكيد الإلغاء", "Confirm cancellation")} confirmDisabled={reason.trim().length < 5} onConfirm={() => cancel.mutate({ requestId, reason: reason.trim() })}>
        <Field label={L("سبب الإلغاء", "Reason")} required><Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={600} /></Field>
      </ConfirmDialog>
    </div>
  );
}

