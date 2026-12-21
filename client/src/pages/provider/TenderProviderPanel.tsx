import { useState } from "react";
import { Ban, CheckCircle2, ClipboardCheck, FileText, Landmark, Megaphone, ShieldCheck, Upload, XCircle } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime, fromLocalInput, toLocalInput } from "@/lib/format";
import { cn } from "@/lib/utils";
import { fileUrl, uploadFiles } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, Money, Note, Num, Section, Spinner, Tag } from "@/components/app/ui";
import { PARTICIPATION_INFO } from "@shared/tender";
import { TenderStages, checkLabel } from "@/pages/buyer/TenderPanel";
import type { RouterOutputs } from "@/pages/buyer/_shared";

type View = NonNullable<RouterOutputs["tender"]["forProvider"]>;

/** What a tender asks of a provider: participation, requirements, addenda, bid bond, and what still blocks an offer. */
export function useTenderForProvider(requestId: string, enabled: boolean) {
  return trpc.tender.forProvider.useQuery({ requestId }, { enabled });
}

export function TenderBlockers({ v }: { v: View }) {
  const { L } = useI18n();
  if (v.canQuote || v.cancelled) return null;
  const text: Record<string, string> = {
    prequal: L("التأهيل المسبق من الشركة", "Prequalification by the company"),
    declaration: L("إقرار استيفاء الشروط", "Eligibility declaration"),
    addenda: L("الإقرار بكل الملاحق", "Acknowledging every addendum"),
    bond: L("بيانات ضمان العطاء", "Bid bond details"),
  };
  if (!["prequal", "bidding"].includes(v.stage)) return null;
  if (v.application?.status === "approved" && v.blockers.length === 0) return <Note tone="success" title={L("أنت مؤهَّل", "You are qualified")}>{L("يمكنك تقديم عرضك الآن وحتى موعد إغلاق العروض.", "You can submit your offer now and until bidding closes.")}</Note>;
  if (v.blockers.length === 0) return null;
  return <Note tone="warn" title={L("قبل أن تقدّم عرضك", "Before you can bid")}><ul className="list-disc ps-5">{v.blockers.map((b) => <li key={b}>{text[b] ?? b}</li>)}</ul></Note>;
}

export default function TenderProviderPanel({ requestId, v, refetch }: { requestId: string; v: View; refetch: () => void }) {
  const { t, L, locale } = useI18n();
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 60_000 });
  const emirates = (regions.data ?? []).filter((r) => r.kind === "emirate");
  const name = (code: string) => { const e = emirates.find((x) => x.code === code); return e ? (locale === "ar" ? e.nameAr : e.nameEn) : code; };
  const rq = v.requirements;
  const my = v.application;
  const [editing, setEditing] = useState(!my);
  const [years, setYears] = useState(my?.answers?.experienceYears != null ? String(my.answers.experienceYears) : "");
  const [turnover, setTurnover] = useState(my?.answers?.annualTurnover ?? "");
  const [largest, setLargest] = useState(my?.answers?.largestProjectValue ?? "");
  const [ems, setEms] = useState<string[]>(my?.answers?.emirates ?? []);
  const [certs, setCerts] = useState<string[]>(my?.answers?.certifications ?? []);
  const [notes, setNotes] = useState(my?.answers?.notes ?? "");
  const [docs, setDocs] = useState<Record<string, { id: string; name: string }>>(() => Object.fromEntries((my?.documents ?? []).map((d) => [d.key, { id: d.attachmentId, name: "" }])));
  const [coi, setCoi] = useState<"none" | "conflict">(my?.coiConflict ? "conflict" : "none");
  const [coiNote, setCoiNote] = useState(my?.coiNote ?? "");
  const [confirm, setConfirm] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const apply = trpc.tender.applyFor.useMutation({ onSuccess: (r) => { setEditing(false); refetch(); toast.success(r.status === "approved" ? L("قُبل إقرارك؛ يمكنك تقديم عرضك.", "Your declaration is accepted; you can bid.") : L("أُرسل طلبك للشركة.", "Your application was sent to the company.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const ack = trpc.tender.ackAddendum.useMutation({ onSuccess: () => { refetch(); toast.success(L("سُجّل إقرارك بالملحق.", "Acknowledgement recorded.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const withdraw = trpc.tender.withdrawApplication.useMutation({ onSuccess: () => { refetch(); toast.success(L("سُحب طلبك.", "Application withdrawn.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  async function upload(key: string, file: File | undefined) {
    if (!file) return;
    setUploading(key);
    try {
      const [f] = await uploadFiles([file], { context: "tender", requestId });
      if (f) setDocs((d) => ({ ...d, [key]: { id: f.id, name: f.name } }));
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      setUploading(null);
    }
  }
  const required = (rq.certifications ?? []);
  const statusTag = my && <Tag tone={my.status === "approved" ? "green" : my.status === "rejected" ? "red" : my.status === "withdrawn" ? "neutral" : "amber"}>{{ submitted: L("بانتظار قرار الشركة", "Awaiting the company's decision"), approved: L("مؤهَّل", "Qualified"), rejected: L("غير مؤهَّل", "Not qualified"), withdrawn: L("مسحوب", "Withdrawn") }[my.status]}</Tag>;
  return (
    <div className="space-y-5" data-testid="tender-provider">
      <Section title={<span className="flex items-center gap-2"><Landmark className="size-4 text-teal" aria-hidden />{L("مناقصة شركة", "Company tender")}</span>} actions={<>{v.companyVerified && <Tag tone="teal"><ShieldCheck className="size-3" aria-hidden />{L("شركة موثّقة", "Verified company")}</Tag>}<Tag tone="gold">{L(PARTICIPATION_INFO[v.participation].ar, PARTICIPATION_INFO[v.participation].en)}</Tag></>}>
        <div className="space-y-3">
          <TenderStages stage={v.stage} twoEnvelope={v.twoEnvelope} prequal={v.participation === "prequal"} />
          {v.cancelled && <Note tone="warn" title={L("أُلغيت المناقصة", "The tender was cancelled")}>{v.cancelReason}</Note>}
          <div className="grid gap-2 text-sm sm:grid-cols-2">
            {v.prequalDeadline && <p><span className="text-muted-foreground">{L("آخر موعد للتأهيل: ", "Prequalification closes: ")}</span><span className="num">{fmtDateTime(v.prequalDeadline, locale)}</span></p>}
            <p><span className="text-muted-foreground">{L("آخر موعد للعروض: ", "Offers close: ")}</span><span className="num">{fmtDateTime(v.quotesDeadline, locale)}</span></p>
            <p><span className="text-muted-foreground">{L("التقييم: ", "Evaluation: ")}</span>{v.twoEnvelope ? L(`فني أولاً (النجاح ${v.technicalPassScore}/100) ثم مالي`, `technical first (pass ${v.technicalPassScore}/100), then financial`) : L("فني ومالي معاً", "technical and financial together")} · {L(`السعر ${v.priceWeight}%`, `price ${v.priceWeight}%`)}</p>
            {v.bidBondRequired && <p><span className="text-muted-foreground">{L("ضمان العطاء: ", "Bid bond: ")}</span><Money value={v.bidBondAmount} currency={v.currency} />{v.bidBondValidityDays ? <> · {L(`صالح ${v.bidBondValidityDays} يوماً بعد موعد العروض`, `valid ${v.bidBondValidityDays} days after the offers deadline`)}</> : null}</p>}
          </div>
          <div>
            <p className="text-sm font-semibold">{L("المعايير الفنية", "Technical criteria")}</p>
            <ul className="mt-1 flex flex-wrap gap-1.5">{v.technicalCriteria.map((c) => <li key={c.key}><Tag>{L(c.labelAr, c.labelEn)} · <Num>{c.weight}</Num></Tag></li>)}</ul>
          </div>
          <div>
            <p className="text-sm font-semibold">{L("شروط الأهلية", "Eligibility requirements")}</p>
            <ul className="mt-1 list-disc space-y-0.5 ps-5 text-sm">
              {rq.minExperienceYears ? <li>{L(`خبرة ${rq.minExperienceYears} سنوات على الأقل`, `At least ${rq.minExperienceYears} years of experience`)}</li> : null}
              {rq.minAnnualTurnover ? <li>{L("حجم أعمال سنوي لا يقل عن ", "Annual turnover of at least ")}<Money value={rq.minAnnualTurnover} /></li> : null}
              {rq.minProjectValue ? <li>{L("مشروع منفّذ بقيمة لا تقل عن ", "A completed project worth at least ")}<Money value={rq.minProjectValue} /></li> : null}
              {rq.emirates?.length ? <li>{L("التغطية: ", "Coverage: ")}{rq.emirates.map(name).join("، ")}</li> : null}
              {required.length ? <li>{L("الشهادات: ", "Certifications: ")}{required.join("، ")}</li> : null}
              {rq.documents?.length ? <li>{L("المستندات: ", "Documents: ")}{rq.documents.map((d) => L(d.labelAr, d.labelEn)).join("، ")}</li> : null}
              {!rq.minExperienceYears && !rq.minAnnualTurnover && !rq.minProjectValue && !rq.emirates?.length && !required.length && !rq.documents?.length && <li>{L("لا شروط إضافية.", "No extra requirements.")}</li>}
            </ul>
            {rq.notes && <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{rq.notes}</p>}
          </div>
        </div>
      </Section>

      <Section title={<span className="flex items-center gap-2"><ClipboardCheck className="size-4 text-teal" aria-hidden />{v.participation === "prequal" ? L("طلب التأهيل", "Prequalification application") : L("إقرار الأهلية", "Eligibility declaration")}{statusTag}</span>}>
        {my && !editing ? (
          <div className="space-y-2" data-testid="my-application" data-status={my.status}>
            <div className="flex flex-wrap gap-1.5">{my.checks.map((c) => <Tag key={c.key} tone={c.ok ? "green" : "red"}>{c.ok ? <CheckCircle2 className="size-3" aria-hidden /> : <XCircle className="size-3" aria-hidden />}{checkLabel(c.key, L, rq.documents)}</Tag>)}</div>
            {my.decisionNote && <Note tone={my.status === "rejected" ? "warn" : "info"} title={L("ملاحظة الشركة", "Company's note")}>{my.decisionNote}</Note>}
            {my.status === "submitted" && <p className="text-sm text-muted-foreground">{L("يصلك إشعار عند قرار الشركة.", "You'll be notified when the company decides.")}</p>}
            {v.appWindowOpen && <div className="flex flex-wrap gap-2">{my.status !== "approved" && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>{L("تعديل وإعادة الإرسال", "Edit and resend")}</Button>}{["submitted", "approved"].includes(my.status) && <Button size="sm" variant="ghost" disabled={withdraw.isPending} onClick={() => withdraw.mutate({ requestId })}><Ban className="size-4" aria-hidden />{L("سحب الطلب", "Withdraw")}</Button>}</div>}
          </div>
        ) : !v.appWindowOpen ? (
          <p className="text-sm text-muted-foreground">{v.previewOnly ? L("وثّق حسابك لتشارك في المناقصات.", "Verify your account to take part in tenders.") : L("انتهت فترة التقديم.", "The application period has ended.")}</p>
        ) : (
          <div className="space-y-3" data-testid="tender-apply">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={L("سنوات الخبرة", "Years of experience")} required={!!rq.minExperienceYears}><Input inputMode="numeric" dir="ltr" value={years} onChange={(e) => setYears(e.target.value.replace(/\D/g, "").slice(0, 2))} data-testid="apply-years" /></Field>
              <Field label={L("حجم الأعمال السنوي (درهم)", "Annual turnover (AED)")} required={!!rq.minAnnualTurnover}><Input inputMode="decimal" dir="ltr" value={turnover} onChange={(e) => setTurnover(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
              <Field label={L("قيمة أكبر مشروع منفّذ (درهم)", "Largest completed project (AED)")} required={!!rq.minProjectValue}><Input inputMode="decimal" dir="ltr" value={largest} onChange={(e) => setLargest(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
            </div>
            <Field label={L("الإمارات التي تغطيها", "Emirates you cover")}>
              <div className="flex flex-wrap gap-1.5">{emirates.map((e) => { const on = ems.includes(e.code); return <button key={e.code} type="button" aria-pressed={on} onClick={() => setEms(on ? ems.filter((x) => x !== e.code) : [...ems, e.code])} className={cn("rounded-full px-3 py-1 text-xs ring-1 ring-inset", on ? "bg-teal text-white ring-teal" : "ring-border hover:ring-teal/50")}>{locale === "ar" ? e.nameAr : e.nameEn}</button>; })}</div>
            </Field>
            {required.length > 0 && <Field label={L("الشهادات التي تحملها", "Certifications you hold")}>
              <div className="flex flex-wrap gap-3">{required.map((c) => <label key={c} className="flex items-center gap-1.5 text-sm"><Checkbox checked={certs.includes(c)} onCheckedChange={(on) => setCerts(on === true ? [...certs, c] : certs.filter((x) => x !== c))} />{c}</label>)}</div>
            </Field>}
            {(rq.documents ?? []).map((d) => (
              <Field key={d.key} label={L(d.labelAr, d.labelEn)} required hint={L("PDF أو صورة. تراه الشركة فقط.", "PDF or image. Only the company sees it.")}>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm hover:border-teal/50">{uploading === d.key ? <Spinner /> : <Upload className="size-4" aria-hidden />}{docs[d.key] ? L("استبدال", "Replace") : L("رفع", "Upload")}<input type="file" className="sr-only" accept=".pdf,image/*" onChange={(e) => void upload(d.key, e.target.files?.[0])} data-testid={`apply-doc-${d.key}`} /></label>
                  {docs[d.key] && <a href={fileUrl(docs[d.key].id)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs text-teal underline"><FileText className="size-3.5" aria-hidden />{docs[d.key].name || L("مرفوع", "Uploaded")}</a>}
                </div>
              </Field>
            ))}
            <Field label={L("نبذة عن خبرتكم في مشاريع مماثلة", "Your experience on similar projects")} hint={L("دون اسم منشأتك أو بيانات تواصل؛ مستنداتك تعرّف بك للشركة.", "Without your business name or contact details; your documents identify you to the company.")}><Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} /></Field>
            <Field label={L("تعارض المصالح", "Conflict of interest")}>
              <div className="flex flex-wrap gap-2"><Button type="button" size="sm" variant={coi === "none" ? "default" : "outline"} onClick={() => setCoi("none")}>{L("لا يوجد", "None")}</Button><Button type="button" size="sm" variant={coi === "conflict" ? "default" : "outline"} onClick={() => setCoi("conflict")}>{L("يوجد، أُفصح عنه", "Yes, I disclose it")}</Button></div>
            </Field>
            {coi === "conflict" && <Field label={L("صف التعارض", "Describe it")} required><Textarea rows={2} value={coiNote} onChange={(e) => setCoiNote(e.target.value)} maxLength={1000} /></Field>}
            <label className="flex items-start gap-2 text-sm"><Checkbox checked={confirm} onCheckedChange={(on) => setConfirm(on === true)} data-testid="apply-confirm" />{L("أقرّ بأن البيانات والمستندات صحيحة، وأقبل استبعادي إن ثبت خلاف ذلك.", "I confirm the information and documents are accurate, and accept exclusion if they are not.")}</label>
            <Button disabled={!confirm || apply.isPending || !!uploading} data-testid="apply-submit" onClick={() => apply.mutate({
              requestId, confirmAccuracy: true, coiConflict: coi === "conflict", coiNote: coiNote.trim() || undefined,
              answers: { experienceYears: years ? Number(years) : null, annualTurnover: turnover || null, largestProjectValue: largest || null, emirates: ems, certifications: certs, notes: notes.trim() || null },
              documents: Object.entries(docs).map(([key, x]) => ({ key, attachmentId: x.id })),
            })}>{apply.isPending && <Spinner />}{v.participation === "prequal" ? L("إرسال طلب التأهيل", "Send application") : L("إرسال الإقرار", "Send declaration")}</Button>
          </div>
        )}
      </Section>

      {v.addenda.length > 0 && (
        <Section title={<span className="flex items-center gap-2"><Megaphone className="size-4 text-teal" aria-hidden />{L("الملاحق الرسمية", "Official addenda")}</span>} description={L("أقرّ بكل ملحق قبل تقديم عرضك أو تعديله.", "Acknowledge each addendum before you submit or revise your offer.")}>
          <ol className="space-y-3">{v.addenda.map((a) => (
            <li key={a.id} className="rounded-lg border border-border p-3" data-testid="provider-addendum" data-acked={a.ackedAt ? "yes" : "no"}>
              <p className="font-semibold">{L("ملحق", "Addendum")} <Num>{a.seq}</Num>: {a.title}</p>
              <p className="mt-1 whitespace-pre-wrap text-sm">{a.body}</p>
              {a.newDeadline && <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">{L("موعد العروض الجديد: ", "New offers deadline: ")}<span className="num">{fmtDateTime(a.newDeadline, locale)}</span></p>}
              {a.ackedAt ? <p className="mt-2 text-xs text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="me-1 inline size-3.5" aria-hidden />{L("أقررت به في ", "Acknowledged on ")}<span className="num">{fmtDateTime(a.ackedAt, locale)}</span></p> : <Button className="mt-2" size="sm" disabled={ack.isPending} onClick={() => ack.mutate({ addendumId: a.id })} data-testid="addendum-ack">{L("أقرّ بالاطلاع على الملحق", "I acknowledge this addendum")}</Button>}
            </li>
          ))}</ol>
        </Section>
      )}

      {v.bidBondRequired && my?.status === "approved" && <BondForm requestId={requestId} v={v} onDone={refetch} />}
    </div>
  );
}

function BondForm({ requestId, v, onDone }: { requestId: string; v: View; onDone: () => void }) {
  const { t, L, locale } = useI18n();
  const b = v.bond;
  const minExpiry = new Date(new Date(v.quotesDeadline).getTime() + (v.bidBondValidityDays ?? 0) * 86400_000);
  const [amount, setAmount] = useState(b?.amount ? String(Number(b.amount)) : v.bidBondAmount ? String(Number(v.bidBondAmount)) : "");
  const [bank, setBank] = useState(b?.bankName ?? "");
  const [no, setNo] = useState(b?.guaranteeNo ?? "");
  const [expires, setExpires] = useState(toLocalInput(b?.expiresAt ?? new Date(minExpiry.getTime() + 7 * 86400_000)).slice(0, 10));
  const [copy, setCopy] = useState<{ id: string; name: string } | null>(b?.attachmentId ? { id: b.attachmentId, name: "" } : null);
  const [busy, setBusy] = useState(false);
  const save = trpc.tender.submitBond.useMutation({ onSuccess: () => { onDone(); toast.success(L("سُجّلت بيانات الضمان.", "Bond details recorded.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const open = (v.stage === "bidding" || v.stage === "prequal") && !v.cancelled;
  return (
    <Section title={<span className="flex items-center gap-2"><ShieldCheck className="size-4 text-teal" aria-hidden />{L("ضمان العطاء", "Bid bond")}{b && <Tag tone={b.status === "accepted" ? "green" : b.status === "rejected" ? "red" : "amber"}>{{ submitted: L("بانتظار مراجعة الشركة", "Awaiting the company's review"), accepted: L("مقبول", "Accepted"), rejected: L("مرفوض", "Rejected"), released: L("مُفرج عنه", "Released") }[b.status]}</Tag>}</span>} description={L("سجّل بيانات الضمان البنكي ونسخة منه. المنصة لا تستلم أي مبالغ ولا تحتفظ بها.", "Record your bank guarantee and a copy. The platform receives and holds no money.")}>
      {b?.reviewNote && <Note tone={b.status === "rejected" ? "warn" : "info"} className="mb-3">{b.reviewNote}</Note>}
      {open && b?.status !== "accepted" ? (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="bond-form">
          <Field label={L("المبلغ", "Amount")} required hint={<>{L("المطلوب: ", "Required: ")}<Money value={v.bidBondAmount} currency={v.currency} /></>}><Input inputMode="decimal" dir="ltr" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} /></Field>
          <Field label={L("البنك المُصدر", "Issuing bank")} required><Input value={bank} onChange={(e) => setBank(e.target.value)} maxLength={200} data-testid="bond-bank" /></Field>
          <Field label={L("رقم الضمان", "Guarantee number")} required><Input dir="ltr" value={no} onChange={(e) => setNo(e.target.value)} maxLength={100} data-testid="bond-no" /></Field>
          <Field label={L("تاريخ الانتهاء", "Expiry date")} required hint={<>{L("لا يقل عن ", "Not before ")}<span className="num">{fmtDateTime(minExpiry, locale)}</span></>}><Input type="date" dir="ltr" value={expires} onChange={(e) => setExpires(e.target.value)} /></Field>
          <Field label={L("نسخة الضمان", "Guarantee copy")} className="sm:col-span-2">
            <div className="flex flex-wrap items-center gap-2"><label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-sm">{busy ? <Spinner /> : <Upload className="size-4" aria-hidden />}{copy ? L("استبدال", "Replace") : L("رفع", "Upload")}<input type="file" className="sr-only" accept=".pdf,image/*" onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; setBusy(true); try { const [u] = await uploadFiles([f], { context: "tender", requestId }); if (u) setCopy({ id: u.id, name: u.name }); } catch (err) { toast.error(errMsg(err, t)); } finally { setBusy(false); } }} /></label>{copy && <a className="text-xs text-teal underline" href={fileUrl(copy.id)} target="_blank" rel="noopener noreferrer">{copy.name || L("مرفوع", "Uploaded")}</a>}</div>
          </Field>
          <div className="sm:col-span-2"><Button disabled={save.isPending || busy || !amount || bank.trim().length < 2 || no.trim().length < 2 || !expires} onClick={() => save.mutate({ requestId, amount, bankName: bank.trim(), guaranteeNo: no.trim(), expiresAt: fromLocalInput(`${expires}T23:59`) ?? new Date(expires), attachmentId: copy?.id })} data-testid="bond-save">{save.isPending && <Spinner />}{L("حفظ بيانات الضمان", "Save bond details")}</Button></div>
        </div>
      ) : b ? (
        <p className="text-sm"><Money value={b.amount} currency={v.currency} /> · {b.bankName} · <span className="num">{b.guaranteeNo}</span> · {L("ينتهي ", "expires ")}<span className="num">{fmtDateTime(b.expiresAt, locale)}</span></p>
      ) : <p className="text-sm text-muted-foreground">{L("انتهت فترة استقبال العروض.", "Bidding has closed.")}</p>}
    </Section>
  );
}
