import { useState } from "react";
import { AddToCalendar } from "@/components/app/CalendarShare";
import { Link } from "wouter";
import { CalendarClock, ClipboardCheck, Siren, Wrench } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ConfirmDialog, Field, KV, Money, Note, Num, Section, Spinner, Tag } from "@/components/app/ui";

type Freq = "monthly" | "quarterly" | "semiannual" | "annual";
type Cycle = Freq | "upfront";
const FREQ: Record<Cycle, [string, string]> = { monthly: ["شهرياً", "Monthly"], quarterly: ["كل 3 أشهر", "Quarterly"], semiannual: ["كل 6 أشهر", "Every 6 months"], annual: ["سنوياً", "Yearly"], upfront: ["دفعة واحدة مقدماً", "Upfront, once"] };
const MONTHS: Record<Freq, number> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
const VISIT_TONE = { scheduled: "blue", done: "amber", confirmed: "green", missed: "red", cancelled: "neutral" } as const;
const VISIT_LABEL: Record<keyof typeof VISIT_TONE, [string, string]> = { scheduled: ["مجدولة", "Scheduled"], done: ["بانتظار تأكيد العميل", "Awaiting client confirmation"], confirmed: ["مؤكدة", "Confirmed"], missed: ["فائتة", "Missed"], cancelled: ["ملغاة", "Cancelled"] };
const PLAN_LABEL: Record<string, [string, string]> = { proposed: ["بانتظار موافقة العميل", "Awaiting client approval"], active: ["سارية", "Active"], declined: ["مرفوضة", "Declined"], ended: ["منتهية", "Ended"], cancelled: ["ملغاة", "Cancelled"] };

/** Project tab: annual maintenance contract — plan, visits, call-outs and billing periods. */
export function MaintenancePanel({ projectId, base }: { projectId: string; base: string }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.maintenance.forProject.useQuery({ projectId });
  const refresh = () => { void utils.maintenance.forProject.invalidate({ projectId }); void utils.billing.invalidate(); };
  const ok = (ar: string, en: string) => () => { refresh(); toast.success(L(ar, en)); };
  const fail = (e: unknown) => toast.error(errMsg(e as never, t));
  const respond = trpc.maintenance.respond.useMutation({ onSuccess: ok("تم حفظ قرارك.", "Your decision was saved."), onError: fail });
  const complete = trpc.maintenance.completeVisit.useMutation({ onSuccess: () => { setVisitId(null); ok("سُجلت الزيارة وأُبلغ العميل.", "Visit recorded; the client was notified.")(); }, onError: fail });
  const confirm = trpc.maintenance.confirmVisit.useMutation({ onSuccess: () => { setReturnId(null); ok("تم.", "Done.")(); }, onError: fail });
  const callout = trpc.maintenance.requestCallout.useMutation({ onSuccess: (r) => { setCalloutOpen(false); ok(r.extraCharge ? "أُرسل طلب الطوارئ (خارج العدد المشمول — قد يُحتسب بتكلفة إضافية)." : "أُرسل طلب الطوارئ للمزود.", r.extraCharge ? "Call-out sent (beyond the included call-outs — may be charged extra)." : "Call-out sent to the provider.")(); }, onError: fail });
  const invoice = trpc.billing.createInvoice.useMutation({ onSuccess: ok("صدرت فاتورة الفترة.", "Period invoice issued."), onError: fail });
  const [proposeOpen, setProposeOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [note, setNote] = useState("");
  const [visitId, setVisitId] = useState<string | null>(null);
  const [report, setReport] = useState("");
  const [returnId, setReturnId] = useState<string | null>(null);
  const [calloutOpen, setCalloutOpen] = useState(false);
  const [calloutText, setCalloutText] = useState("");
  const d = q.data;
  if (!d) return null;
  const { plan, side } = d;

  if (!plan || (plan.status === "declined" && d.canPropose)) return <Section title={L("عقد الصيانة الدوري", "Maintenance contract")} description={L("للخدمات المتكررة: زيارات مجدولة، استجابة للطوارئ خلال مدة محددة، وفواتير على دفعات.", "For recurring services: scheduled visits, emergency response within an agreed time, and billing in periods.")}
    actions={d.canPropose ? <Button onClick={() => setProposeOpen(true)}><Wrench className="size-4" aria-hidden />{L("اقتراح خطة صيانة", "Propose a maintenance plan")}</Button> : undefined}>
    {plan?.status === "declined" && <Note tone="warn" title={L("رفض العميل الخطة السابقة", "The client declined the previous plan")}>{plan.decisionNote}</Note>}
    {!plan && <p className="text-sm text-muted-foreground">{side === "provider" ? L("اقترح خطة الزيارات والفوترة؛ تبدأ بعد موافقة العميل.", "Propose the visit and billing plan; it starts once the client accepts.") : L("لم يقترح المزود خطة صيانة لهذا المشروع.", "The provider has not proposed a maintenance plan for this project.")}</p>}
    <ProposeDialog open={proposeOpen} onOpenChange={setProposeOpen} projectId={projectId} onDone={refresh} />
  </Section>;

  const pendingVisit = d.visits.find((v) => v.id === visitId);
  return <Section title={L("عقد الصيانة الدوري", "Maintenance contract")}
    actions={side === "buyer" && plan.status === "active" ? <Button variant="outline" onClick={() => { setCalloutText(""); setCalloutOpen(true); }}><Siren className="size-4" aria-hidden />{L("طلب صيانة طارئ", "Emergency call-out")}</Button> : undefined}>
    <div className="mb-4 flex flex-wrap items-center gap-2"><Tag tone={plan.status === "active" ? "green" : plan.status === "proposed" ? "amber" : "neutral"}>{L(...(PLAN_LABEL[plan.status] ?? [plan.status, plan.status]))}</Tag></div>
    <KV items={[
      { k: L("المدة", "Term"), v: <><Num>{plan.termMonths}</Num> {L("شهراً", "months")} · {fmtDate(plan.startDate, locale)} – {fmtDate(plan.endDate, locale)}</> },
      { k: L("الزيارات", "Visits"), v: L(...FREQ[plan.visitFrequency]) },
      { k: L("الفوترة", "Billing"), v: L(...FREQ[plan.billingCycle]) },
      { k: L("الاستجابة للطوارئ", "Emergency response"), v: <>{L("خلال", "within")} <Num>{plan.responseHours}</Num> {L("ساعة", "hours")}</> },
      { k: L("زيارات طوارئ مشمولة", "Included call-outs"), v: <><Num>{d.calloutsUsed}</Num> / <Num>{plan.includedCallouts}</Num> {L("مستخدمة", "used")}</> },
      ...(plan.scopeNote ? [{ k: L("نطاق العمل", "Scope"), v: plan.scopeNote }] : []),
    ]} />
    {plan.status === "proposed" && (side === "buyer"
      ? <div className="mt-4 flex flex-wrap gap-2"><Button onClick={() => respond.mutate({ planId: plan.id, accept: true })} disabled={respond.isPending}>{respond.isPending && <Spinner />}{L("قبول الخطة وجدولة الزيارات", "Accept and schedule visits")}</Button><Button variant="outline" onClick={() => { setNote(""); setDeclineOpen(true); }}>{L("رفض مع سبب", "Decline with a reason")}</Button></div>
      : <Note className="mt-4">{L("بانتظار موافقة العميل. تُجدول الزيارات بعد القبول.", "Awaiting the client's approval. Visits are scheduled once accepted.")}</Note>)}

    {d.visits.length > 0 && <div className="mt-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="flex items-center gap-2 font-semibold"><CalendarClock className="size-4" aria-hidden />{L("الزيارات", "Visits")}</h3>
        <AddToCalendar testId="visits-calendar" filename={`maintenance-${plan.id}`} calName={L("زيارات الصيانة", "Maintenance visits")} label={L("أضف الزيارات إلى تقويمي", "Add visits to my calendar")}
          events={d.visits.filter((v) => v.status === "scheduled" && new Date(v.dueDate).getTime() > Date.now() - 86400_000).map((v) => ({ uid: `mv-${v.id}`, title: `${v.kind === "callout" ? L("زيارة طوارئ", "Call-out visit") : L("زيارة صيانة", "Maintenance visit")} #${v.seq}`, start: new Date(v.dueDate), allDay: v.kind !== "callout", url: window.location.href }))} /></div>
      <ul className="divide-y divide-border rounded-xl border border-border text-sm">
        {d.visits.map((v) => <li key={v.id} className="flex flex-wrap items-center gap-2 p-3">
          <Num className="w-8 text-muted-foreground">#{v.seq}</Num>
          {v.kind === "callout" ? <Tag tone="red">{L("طوارئ", "Call-out")}</Tag> : <Tag tone="teal">{L("دورية", "Routine")}</Tag>}
          <span>{v.kind === "callout" ? fmtDateTime(v.dueDate, locale) : fmtDate(v.dueDate, locale)}</span>
          <Tag tone={VISIT_TONE[v.status]}>{L(...VISIT_LABEL[v.status])}</Tag>
          {v.extraCharge && <Tag tone="gold">{L("خارج المشمول", "Extra")}</Tag>}
          <span className="ms-auto flex gap-2">
            {side === "provider" && plan.status === "active" && ["scheduled", "missed"].includes(v.status) && <Button size="sm" variant="outline" onClick={() => { setReport(""); setVisitId(v.id); }}><ClipboardCheck className="size-4" aria-hidden />{L("تسجيل الزيارة", "Record visit")}</Button>}
            {side === "buyer" && v.status === "done" && <><Button size="sm" onClick={() => confirm.mutate({ visitId: v.id, ok: true })} disabled={confirm.isPending}>{L("تأكيد", "Confirm")}</Button><Button size="sm" variant="outline" onClick={() => { setNote(""); setReturnId(v.id); }}>{L("إعادة", "Send back")}</Button></>}
          </span>
          {(v.request || v.report || v.buyerNote) && <div className="w-full space-y-1 ps-10 text-xs text-muted-foreground">
            {v.request && <p><span className="font-medium text-foreground">{L("الطلب", "Request")}:</span> {v.request}</p>}
            {v.report && <p><span className="font-medium text-foreground">{L("تقرير المزود", "Provider report")}:</span> {v.report}</p>}
            {v.buyerNote && <p><span className="font-medium text-foreground">{L("ملاحظة العميل", "Client note")}:</span> {v.buyerNote}</p>}
          </div>}
        </li>)}
      </ul>
    </div>}

    {d.billing.length > 0 && plan.status !== "proposed" && <div className="mt-6">
      <h3 className="mb-2 font-semibold">{L("دفعات الفوترة", "Billing periods")}</h3>
      <ul className="divide-y divide-border rounded-xl border border-border text-sm">
        {d.billing.map((b) => <li key={b.period} className="flex flex-wrap items-center gap-2 p-3">
          <Num className="w-8 text-muted-foreground">#{b.period}</Num>
          <span>{fmtDate(b.from, locale)} – {fmtDate(b.to, locale)}</span>
          <Money value={b.amount} currency={d.currency} className="font-semibold" />
          <span className="ms-auto">
            {b.invoice ? <Link href={`${base}/invoices/${b.invoice.id}`} className="text-primary hover:underline"><Num>{b.invoice.invoiceNo}</Num></Link>
              : side === "provider" && plan.status === "active" ? <Button size="sm" variant="outline" disabled={!b.due || invoice.isPending} title={b.due ? undefined : L("لم تبدأ الفترة بعد.", "The period has not started yet.")} onClick={() => invoice.mutate({ projectId, maintenancePeriod: b.period })}>{L("إصدار فاتورة الفترة", "Invoice this period")}</Button>
              : <span className="text-xs text-muted-foreground">{b.due ? L("لم تصدر بعد", "Not invoiced yet") : L("لم تبدأ", "Not started")}</span>}
          </span>
        </li>)}
      </ul>
    </div>}

    <ConfirmDialog open={declineOpen} onOpenChange={setDeclineOpen} pending={respond.isPending} destructive confirmDisabled={note.trim().length < 3} title={L("رفض خطة الصيانة", "Decline the maintenance plan")} description={L("يستطيع المزود تعديلها واقتراحها من جديد.", "The provider can adjust and propose again.")} confirmLabel={L("رفض", "Decline")}
      onConfirm={() => { respond.mutate({ planId: plan.id, accept: false, note: note.trim() }, { onSuccess: () => setDeclineOpen(false) }); }}>
      <Field label={L("السبب", "Reason")} required htmlFor="amc-decline"><Textarea id="amc-decline" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </ConfirmDialog>
    <ConfirmDialog open={!!visitId} onOpenChange={(v) => { if (!v) setVisitId(null); }} pending={complete.isPending} confirmDisabled={report.trim().length < 10} title={L(`تسجيل الزيارة #${pendingVisit?.seq ?? ""}`, `Record visit #${pendingVisit?.seq ?? ""}`)} description={L("اكتب ما تم فحصه وإنجازه والقطع المستبدلة. يؤكده العميل بعدها.", "Write what was checked, done and replaced. The client confirms it next.")} confirmLabel={L("حفظ التقرير", "Save report")}
      onConfirm={() => { if (visitId) complete.mutate({ visitId, report: report.trim() }); }}>
      <Field label={L("تقرير الزيارة", "Visit report")} required htmlFor="amc-report"><Textarea id="amc-report" rows={4} maxLength={4000} value={report} onChange={(e) => setReport(e.target.value)} /></Field>
    </ConfirmDialog>
    <ConfirmDialog open={!!returnId} onOpenChange={(v) => { if (!v) setReturnId(null); }} pending={confirm.isPending} confirmDisabled={note.trim().length < 3} title={L("إعادة الزيارة للمزود", "Send the visit back")} confirmLabel={L("إعادة", "Send back")}
      onConfirm={() => { if (returnId) confirm.mutate({ visitId: returnId, ok: false, note: note.trim() }); }}>
      <Field label={L("ما الذي لم يتم؟", "What is missing?")} required htmlFor="amc-ret"><Textarea id="amc-ret" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
    </ConfirmDialog>
    <ConfirmDialog open={calloutOpen} onOpenChange={setCalloutOpen} pending={callout.isPending} confirmDisabled={calloutText.trim().length < 10} title={L("طلب صيانة طارئ", "Emergency call-out")}
      description={d.calloutsUsed >= plan.includedCallouts ? L(`استُخدمت كل الزيارات المشمولة (${plan.includedCallouts}). قد يُحتسب هذا الطلب بتكلفة إضافية.`, `All included call-outs (${plan.includedCallouts}) are used. This one may be charged extra.`) : L(`يستجيب المزود خلال ${plan.responseHours} ساعة.`, `The provider responds within ${plan.responseHours} hours.`)}
      confirmLabel={L("إرسال", "Send")} onConfirm={() => callout.mutate({ planId: plan.id, description: calloutText.trim() })}>
      <Field label={L("وصف المشكلة", "Describe the problem")} required htmlFor="amc-call"><Textarea id="amc-call" rows={3} maxLength={1000} value={calloutText} onChange={(e) => setCalloutText(e.target.value)} /></Field>
    </ConfirmDialog>
  </Section>;
}

function ProposeDialog({ open, onOpenChange, projectId, onDone }: { open: boolean; onOpenChange: (v: boolean) => void; projectId: string; onDone: () => void }) {
  const { t, L } = useI18n();
  const today = new Date().toISOString().slice(0, 10);
  const [start, setStart] = useState(today);
  const [term, setTerm] = useState("12");
  const [freq, setFreq] = useState<Freq>("quarterly");
  const [cycle, setCycle] = useState<Cycle>("quarterly");
  const [hours, setHours] = useState("24");
  const [callouts, setCallouts] = useState("2");
  const [scope, setScope] = useState("");
  const propose = trpc.maintenance.propose.useMutation({ onSuccess: () => { onOpenChange(false); onDone(); toast.success(L("أُرسلت الخطة للعميل للموافقة.", "Plan sent to the client for approval.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const termN = Number(term);
  const bad = !/^\d{1,2}$/.test(term) || termN < 1 || termN > 36 || MONTHS[freq] > termN || (cycle !== "upfront" && MONTHS[cycle] > termN) || !/^\d{1,3}$/.test(hours) || Number(hours) < 1 || Number(hours) > 168 || !/^\d{1,3}$/.test(callouts) || !start;
  const visits = !bad ? Math.ceil(termN / MONTHS[freq]) : 0;
  const pick = (v: Cycle, set: (x: never) => void, opts: Cycle[]) => <Select value={v} onValueChange={(x) => set(x as never)}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent>{opts.map((o) => <SelectItem key={o} value={o}>{L(...FREQ[o])}</SelectItem>)}</SelectContent></Select>;
  return <ConfirmDialog open={open} onOpenChange={(v) => { if (!propose.isPending) onOpenChange(v); }} pending={propose.isPending} confirmDisabled={bad} title={L("اقتراح خطة صيانة", "Propose a maintenance plan")} description={L("قيمة العقد تُقسم بالتساوي على دفعات الفوترة.", "The contract value is split equally across the billing periods.")} confirmLabel={L("إرسال للعميل", "Send to client")}
    onConfirm={() => propose.mutate({ projectId, startDate: new Date(`${start}T00:00:00`), termMonths: termN, visitFrequency: freq, billingCycle: cycle, responseHours: Number(hours), includedCallouts: Number(callouts), scopeNote: scope.trim() || undefined })}>
    <div className="grid gap-3 sm:grid-cols-2">
      <Field label={L("تاريخ البدء", "Start date")} htmlFor="amc-start"><Input id="amc-start" type="date" dir="ltr" className="num text-start" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
      <Field label={L("المدة (أشهر)", "Term (months)")} htmlFor="amc-term"><Input id="amc-term" dir="ltr" inputMode="numeric" className="num" value={term} onChange={(e) => setTerm(e.target.value)} /></Field>
      <Field label={L("تكرار الزيارات", "Visit frequency")}>{pick(freq, setFreq, ["monthly", "quarterly", "semiannual", "annual"])}</Field>
      <Field label={L("دورة الفوترة", "Billing cycle")}>{pick(cycle, setCycle, ["monthly", "quarterly", "semiannual", "annual", "upfront"])}</Field>
      <Field label={L("الاستجابة للطوارئ (ساعات)", "Emergency response (hours)")} htmlFor="amc-hours"><Input id="amc-hours" dir="ltr" inputMode="numeric" className="num" value={hours} onChange={(e) => setHours(e.target.value)} /></Field>
      <Field label={L("زيارات طوارئ مشمولة", "Included call-outs")} htmlFor="amc-calls"><Input id="amc-calls" dir="ltr" inputMode="numeric" className="num" value={callouts} onChange={(e) => setCallouts(e.target.value)} /></Field>
    </div>
    <Field label={L("نطاق كل زيارة (اختياري)", "Scope of each visit (optional)")} htmlFor="amc-scope"><Textarea id="amc-scope" rows={2} maxLength={2000} value={scope} onChange={(e) => setScope(e.target.value)} /></Field>
    {!bad ? <p className="text-sm text-muted-foreground">{L(`${visits} زيارات مجدولة خلال ${termN} شهراً.`, `${visits} scheduled visits over ${termN} months.`)}</p> : <p className="text-sm text-destructive">{L("تحقق من القيم: التكرار ودورة الفوترة لا يتجاوزان المدة، والاستجابة بين 1 و168 ساعة.", "Check the values: frequency and billing cycle within the term, response 1–168 hours.")}</p>}
  </ConfirmDialog>;
}
