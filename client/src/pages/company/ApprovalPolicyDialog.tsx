import { useState } from "react";
import { toast } from "sonner";
import { Plus, Trash2 } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, Note, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { ENTITY_TYPES, POLICY_ROLES, entityTypeLabel, roleLabel, roleOptions, type ApprovalStep, type EntityType, type MemberRow, type PolicyRow } from "./_shared";

export function PolicyStepsSummary({ steps, L }: { steps: ApprovalStep[]; L: (ar: string, en: string) => string }) {
  if (!steps.length) return <>—</>;
  return <ol className="space-y-1 text-xs text-muted-foreground">{steps.map((s, i) => <li key={i}><span className="num">{s.step}</span>. <Tag>{roleLabel(s.orgRole, L)}</Tag>{s.userId ? <span className="ms-1">{L("مكلّف بشخص محدد", "Specific assignee")}</span> : null}{s.slaHours ? <span className="ms-1">· <span className="num">{s.slaHours}</span> {L("ساعة للمعالجة", "hours SLA")}</span> : null}</li>)}</ol>;
}

type StepDraft = { orgRole: string; assignee: string; sla: string };

export default function ApprovalPolicyDialog({ orgId, policy, members, onOpenChange, onSaved }: {
  orgId: string; policy: PolicyRow | null; members: MemberRow[];
  onOpenChange: (v: boolean) => void; onSaved: () => void;
}) {
  const { L, t } = useI18n();
  const [name, setName] = useState(policy?.name ?? "");
  const [entityType, setEntityType] = useState<string>(policy?.entityType ?? "service_request");
  const [minAmount, setMinAmount] = useState(policy?.minAmount ?? "");
  const [maxAmount, setMaxAmount] = useState(policy?.maxAmount ?? "");
  const [preventSelf, setPreventSelf] = useState(policy?.preventSelfApproval ?? true);
  const [isActive, setIsActive] = useState(policy?.isActive ?? true);
  const [steps, setSteps] = useState<StepDraft[]>(() => {
    const source: ApprovalStep[] = policy?.steps.length ? policy.steps : [{ step: 1, orgRole: "approver" }];
    return source.map((s) => ({ orgRole: s.orgRole, assignee: s.userId ? String(s.userId) : "", sla: s.slaHours ? String(s.slaHours) : "" }));
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = trpc.org.saveApprovalPolicy.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  const assignees = members.filter((m) => m.status === "active" && m.userId != null).map((m) => ({ value: String(m.userId), label: m.name || m.userEmail || m.email || `${L("عضو", "Member")} ${m.userId}` }));
  function setStep(i: number, patch: Partial<StepDraft>) { setSteps((s) => s.map((step, index) => index === i ? { ...step, ...patch } : step)); setErrors({}); }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (save.isPending) return;
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.name = L("أدخل اسم السياسة (حرفان على الأقل)", "Enter a policy name (at least two characters)");
    if (name.trim().length > 200) next.name = L("الاسم أطول من الحد المسموح", "The name exceeds the allowed length");
    const decimal = /^\d+(\.\d+)?$/;
    for (const [key, val] of [["min", minAmount], ["max", maxAmount]] as const) {
      if (val.trim() && (!decimal.test(val.trim()) || val.trim().length > 24)) next[key] = L("أدخل مبلغاً غير سالب برقم عشري، دون أكثر من 24 خانة", "Enter a non-negative decimal amount, up to 24 characters");
    }
    if (minAmount && maxAmount && decimal.test(minAmount) && decimal.test(maxAmount) && Number(maxAmount) < Number(minAmount)) next.range = L("الحد الأعلى يجب أن يكون مساوياً للحد الأدنى أو أكبر منه", "The upper limit must be at least the lower limit");
    if (!steps.length) next.steps = L("أضف خطوة موافقة واحدة على الأقل", "Add at least one approval step");
    for (const [i, s] of steps.entries()) {
      if (s.sla && (!/^\d+$/.test(s.sla) || Number(s.sla) < 1 || Number(s.sla) > 720)) next[`sla-${i}`] = L("مهلة المعالجة من 1 إلى 720 ساعة", "SLA must be from 1 to 720 hours");
      if (s.assignee && !assignees.some((a) => a.value === s.assignee)) next[`assignee-${i}`] = L("اختر عضواً نشطاً من القائمة", "Choose an active member from the list");
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({
        orgId, id: policy?.id, name: name.trim(), entityType: entityType as EntityType,
        minAmount: minAmount.trim() || undefined, maxAmount: maxAmount.trim() || undefined,
        preventSelfApproval: preventSelf, isActive,
        steps: steps.map((s, i) => ({ step: i + 1, orgRole: s.orgRole as (typeof POLICY_ROLES)[number], ...(s.assignee ? { userId: Number(s.assignee) } : {}), ...(s.sla ? { slaHours: Number(s.sla) } : {}) })),
      });
      toast.success(L("تم حفظ سياسة الموافقة", "Approval policy saved")); onSaved();
    } catch { /* mutation onError reports the server error */ }
  }
  return <Dialog open onOpenChange={(v) => { if (!save.isPending) onOpenChange(v); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader><DialogTitle>{policy ? t("a.edit") : L("سياسة موافقة جديدة", "New approval policy")}</DialogTitle><DialogDescription>{L("حدّد متى تحتاج الطلبات إلى موافقة، ومن يقرّر وبأي ترتيب.", "Set when requests need approval, who decides and in what order.")}</DialogDescription></DialogHeader>
      <form onSubmit={submit} className="space-y-5">
        <Field label={L("اسم السياسة", "Policy name")} htmlFor="policy-name" required error={errors.name}><Input id="policy-name" value={name} onChange={(e) => { setName(e.target.value); setErrors({}); }} maxLength={200} required disabled={save.isPending} /></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={L("نوع السجل", "Record type")} htmlFor="policy-entity" hint={entityType === "award" ? L("تتوقف الترسية قبل إنشاء العقد حتى تكتمل الموافقات، ثم تُنفّذ تلقائياً.", "The award waits before the contract is created until approvals are in, then goes ahead automatically.") : entityType === "change_order" ? L("تتوقف موافقة الشركة على أي زيادة في السعر حتى تكتمل الموافقات. المبلغ هو قيمة الزيادة.", "The company's agreement to a price increase waits for the approvals. The amount is the increase.") : entityType === "service_request" ? L("يتوقف الطلب قبل نشره للمزودين حتى تكتمل الموافقات.", "The request waits before it reaches providers until approvals are in.") : undefined}><SimpleSelect id="policy-entity" value={entityType} onChange={setEntityType} options={ENTITY_TYPES.filter((type) => type !== "purchase_order" || policy?.entityType === "purchase_order").map((type) => ({ value: type, label: entityTypeLabel(type, L) }))} disabled={save.isPending} /></Field>
          <div className="flex flex-col justify-end gap-2 rounded-lg border border-border p-3"><label htmlFor="policy-active" className="flex items-center justify-between gap-3 text-sm font-medium"><span>{L("السياسة مفعّلة", "Policy active")}</span><Switch id="policy-active" checked={isActive} onCheckedChange={setIsActive} disabled={save.isPending} /></label><p className="text-xs text-muted-foreground">{L("توقف السياسة المعطّلة عن فرض الموافقات.", "An inactive policy no longer triggers approvals.")}</p></div>
        </div>
        <Note tone="warn">{L("تنفيذ الموافقة آلياً يدعم طلبات الخدمات حالياً. يمكن حفظ سياسات أنواع أخرى، لكنها ليست تشغيلاً لموافقات أوامر الشراء أو أوامر التغيير أو الترسية.", "Approval execution currently supports service requests. Other record types can be saved, but are not an implemented approval flow for purchase orders, change orders or awards.")}</Note>
        <div><div className="mb-3"><h3 className="text-sm font-semibold">{L("نطاق المبلغ", "Amount range")}</h3><p className="mt-1 text-xs text-muted-foreground">{L("بالدرهم الإماراتي. حد أدنى أو أقصى فارغ يعني عدم تحديد حد من هذه الجهة. الفارغان يعني جميع المبالغ، بما فيها الطلبات دون ميزانية.", "In AED. An empty lower or upper limit means no bound on that side. Both empty means all amounts, including requests without a budget.")}</p></div><div className="grid gap-4 sm:grid-cols-2">
          <Field label={L("الحد الأدنى — AED", "Minimum — AED")} htmlFor="policy-min" error={errors.min}><Input id="policy-min" inputMode="decimal" value={minAmount} onChange={(e) => { setMinAmount(e.target.value); setErrors({}); }} dir="ltr" className="text-start" placeholder={L("بدون حد أدنى", "No minimum")} maxLength={24} disabled={save.isPending} /></Field>
          <Field label={L("الحد الأعلى — AED", "Maximum — AED")} htmlFor="policy-max" error={errors.range ?? errors.max}><Input id="policy-max" inputMode="decimal" value={maxAmount} onChange={(e) => { setMaxAmount(e.target.value); setErrors({}); }} dir="ltr" className="text-start" placeholder={L("بدون حد أعلى", "No maximum")} maxLength={24} disabled={save.isPending} /></Field>
        </div></div>
        <div className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-semibold">{L("خطوات الموافقة", "Approval steps")}</h3><Button type="button" variant="outline" size="sm" disabled={steps.length >= 10 || save.isPending} title={steps.length >= 10 ? L("الحد الأقصى عشر خطوات", "Maximum ten steps") : undefined} onClick={() => setSteps((s) => [...s, { orgRole: "approver", assignee: "", sla: "" }])}><Plus className="size-4" aria-hidden />{L("إضافة خطوة", "Add step")}</Button></div>
          {steps.map((s, i) => <div key={i} className="space-y-3 rounded-lg border border-border bg-muted/20 p-4"><div className="flex items-center justify-between"><h4 className="text-sm font-semibold">{L("الخطوة", "Step")} <span className="num">{i + 1}</span></h4><Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`${L("حذف خطوة", "Remove step")} ${i + 1}`} disabled={steps.length === 1 || save.isPending} title={steps.length === 1 ? L("يجب أن تبقى خطوة موافقة واحدة على الأقل", "At least one approval step is required") : L("حذف الخطوة", "Remove step")} onClick={() => setSteps((list) => list.filter((_, index) => index !== i))}><Trash2 className="size-4 text-destructive" /></Button></div><div className="grid gap-3 sm:grid-cols-2"><Field label={L("دور الموافقة", "Approval role")} htmlFor={`policy-role-${i}`}><SimpleSelect id={`policy-role-${i}`} value={s.orgRole} onChange={(v) => setStep(i, { orgRole: v, assignee: "" })} options={roleOptions(L, POLICY_ROLES)} disabled={save.isPending} /></Field><Field label={L("شخص محدد (اختياري)", "Specific assignee (optional)")} htmlFor={`policy-assignee-${i}`} error={errors[`assignee-${i}`]} hint={L("دون تعيين شخص، تطبق المنصة دور الموافقة.", "Without a specific assignee, the platform checks the approval role.")}><SimpleSelect id={`policy-assignee-${i}`} value={s.assignee || "__all"} onChange={(v) => setStep(i, { assignee: v === "__all" ? "" : v })} options={[{ value: "__all", label: L("أي عضو بهذا الدور", "Any member in this role") }, ...assignees]} disabled={save.isPending} /></Field><Field label={L("مهلة المعالجة بالساعات (اختياري)", "SLA in hours (optional)")} htmlFor={`policy-sla-${i}`} error={errors[`sla-${i}`]}><Input id={`policy-sla-${i}`} type="number" inputMode="numeric" min={1} max={720} step={1} value={s.sla} onChange={(e) => setStep(i, { sla: e.target.value })} dir="ltr" className="text-start" placeholder="1–720" disabled={save.isPending} /></Field></div></div>)}
          {errors.steps ? <p role="alert" className="text-xs text-destructive">{errors.steps}</p> : null}
        </div>
        <label htmlFor="policy-self" className="flex items-start gap-3 rounded-lg border border-border p-3 text-sm"><Switch id="policy-self" checked={preventSelf} onCheckedChange={setPreventSelf} disabled={save.isPending} /><span><span className="block font-medium">{L("منع صاحب الطلب من الموافقة عليه", "Prevent self-approval")}</span><span className="mt-1 block text-xs text-muted-foreground">{L("يمنع الموافقة على الطلب من الشخص الذي قدّمه.", "The requester cannot approve their own request.")}</span></span></label>
        <Note>{L("تنطبق الموافقات فقط عندما يربط الطلب بشركة ويطابق سياسة مفعّلة. يجب إضافة اختيار الشركة إلى معالج الطلب.", "Approvals apply only when a request is linked to an organization and matches an active policy. Organization selection must be supported by the request wizard.")}</Note>
        <DialogFooter className="gap-2"><Button type="button" variant="outline" disabled={save.isPending} onClick={() => onOpenChange(false)}>{t("a.cancel")}</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? <Spinner /> : null}{t("a.save")}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
