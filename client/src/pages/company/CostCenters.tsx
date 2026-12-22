import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pencil, Plus } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Field, Money, Note, Section, Spinner, Tag } from "@/components/app/ui";
import type { Outputs } from "@/pages/shared/common";

type CC = Outputs["org"]["costCenters"][number];
type Branch = { id: string; name: string; isActive: boolean };

function CostCenterDialog({ orgId, cc, branches, onClose, onSaved }: { orgId: string; cc: CC | null; branches: Branch[]; onClose: () => void; onSaved: () => void }) {
  const { L, t } = useI18n();
  const [code, setCode] = useState(cc?.code ?? "");
  const [name, setName] = useState(cc?.name ?? "");
  const [branchId, setBranchId] = useState(cc?.branchId ?? "");
  const [budget, setBudget] = useState(cc?.budgetAmount ? String(Number(cc.budgetAmount)) : "");
  const [isActive, setIsActive] = useState(cc?.isActive ?? true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = trpc.org.saveCostCenter.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const next: Record<string, string> = {};
    if (!code.trim()) next.code = L("أدخل رمزاً قصيراً، مثل MKT أو 4100", "Enter a short code, e.g. MKT or 4100");
    if (name.trim().length < 2) next.name = L("أدخل اسماً لا يقل عن حرفين", "Enter a name of at least two characters");
    if (budget && !/^\d{1,14}(\.\d{1,2})?$/.test(budget)) next.budget = L("أدخل مبلغاً صحيحاً بالدرهم", "Enter a valid amount in AED");
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({ orgId, id: cc?.id, code: code.trim(), name: name.trim(), branchId: branchId || null, budgetAmount: budget || null, isActive });
      toast.success(L("حُفظ مركز التكلفة", "Cost center saved"));
      onSaved();
    } catch { /* reported by onError */ }
  }
  return <Dialog open onOpenChange={(v) => { if (!v && !save.isPending) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader><DialogTitle>{cc ? t("a.edit") : L("مركز تكلفة جديد", "New cost center")}</DialogTitle><DialogDescription>{L("تختاره عند إنشاء طلب الشركة، فيظهر الإنفاق عليه في التقارير.", "Chosen on company requests, so spending on it shows in reports.")}</DialogDescription></DialogHeader>
      <form onSubmit={submit} className="space-y-4" data-testid="cost-center-form">
        <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
          <Field label={L("الرمز", "Code")} htmlFor="cc-code" error={errors.code}><Input id="cc-code" value={code} maxLength={40} onChange={(e) => setCode(e.target.value)} dir="ltr" /></Field>
          <Field label={L("الاسم", "Name")} htmlFor="cc-name" error={errors.name}><Input id="cc-name" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} placeholder={L("مثال: صيانة المباني", "e.g. Facilities maintenance")} /></Field>
        </div>
        <Field label={L("الفرع (اختياري)", "Branch (optional)")} htmlFor="cc-branch">
          <select id="cc-branch" value={branchId} onChange={(e) => setBranchId(e.target.value)} className="h-10 w-full rounded-lg border border-input bg-card px-2 text-sm">
            <option value="">{L("كل الفروع", "All branches")}</option>
            {branches.filter((b) => b.isActive || b.id === branchId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </Field>
        <Field label={L("الميزانية السنوية بالدرهم (اختياري)", "Yearly budget in AED (optional)")} htmlFor="cc-budget" error={errors.budget} hint={L("تُقارن بالترسيات هذه السنة، للمتابعة فقط ولا تمنع الترسية.", "Compared with this year's awards, for tracking only; it does not block an award.")}>
          <Input id="cc-budget" inputMode="decimal" value={budget} onChange={(e) => setBudget(e.target.value)} dir="ltr" />
        </Field>
        <label className="flex items-center gap-3 text-sm"><Switch checked={isActive} onCheckedChange={setIsActive} />{L("متاح للطلبات الجديدة", "Available for new requests")}</label>
        <DialogFooter><Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>{t("a.cancel")}</Button><Button type="submit" disabled={save.isPending}>{save.isPending && <Spinner />}{t("a.save")}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

/** The company's cost centers: code, name, branch, yearly budget and what was awarded against it this year. */
export function CostCentersSection({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.org.costCenters.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const branches = trpc.org.branches.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const [editor, setEditor] = useState<CC | null | undefined>(undefined);
  useEffect(() => setEditor(undefined), [orgId]);
  const branchName = (id: string | null) => (id ? branches.data?.find((b) => b.id === id)?.name ?? "—" : L("كل الفروع", "All branches"));
  const columns: Column<CC>[] = [
    { key: "code", header: L("الرمز", "Code"), cell: (c) => <span className="num font-medium" dir="ltr">{c.code}</span>, searchValue: (c) => c.code, sortValue: (c) => c.code },
    { key: "name", header: L("الاسم", "Name"), cell: (c) => c.name, searchValue: (c) => c.name, sortValue: (c) => c.name },
    { key: "branch", header: L("الفرع", "Branch"), cell: (c) => branchName(c.branchId), hideOnMobile: true },
    { key: "spent", header: L("الترسيات هذه السنة", "Awarded this year"), cell: (c) => {
      const spent = Number(c.spentThisYear), budget = c.budgetAmount ? Number(c.budgetAmount) : null;
      const pct = budget ? Math.round((spent / budget) * 100) : null;
      return <div className="min-w-36" data-testid="cc-spent"><Money value={c.spentThisYear} currency="AED" />{budget != null && <><span className="text-xs text-muted-foreground"> / <Money value={c.budgetAmount!} currency="AED" /></span>
        <div className="mt-1 h-1.5 overflow-hidden rounded bg-muted" aria-hidden><div className={pct! > 100 ? "h-full bg-destructive" : pct! >= 80 ? "h-full bg-amber-400" : "h-full bg-teal"} style={{ width: `${Math.min(100, pct!)}%` }} /></div>
        {pct! >= 80 && <p className={pct! > 100 ? "mt-0.5 text-xs text-destructive" : "mt-0.5 text-xs text-amber-700 dark:text-amber-300"}>{pct! > 100 ? L(`تجاوز الميزانية (${pct}٪)`, `Over budget (${pct}%)`) : L(`استُهلك ${pct}٪`, `${pct}% used`)}</p>}</>}</div>;
    }, sortValue: (c) => Number(c.spentThisYear) },
    { key: "active", header: t("a.status"), cell: (c) => <Tag tone={c.isActive ? "green" : "neutral"}>{c.isActive ? L("مفعّل", "Active") : L("معطّل", "Inactive")}</Tag> },
    { key: "actions", header: t("a.actions"), cell: (c) => <Button variant="ghost" size="icon" className="size-8" aria-label={`${t("a.edit")} ${c.name}`} disabled={!canManage} onClick={() => setEditor(c)}><Pencil className="size-4" aria-hidden /></Button> },
  ];
  return <Section id="cost-centers" title={L("مراكز التكلفة", "Cost centers")} description={L("حدّد على أي قسم أو مشروع يُحسب كل طلب. تختاره عند إنشاء الطلب، ويظهر في تقرير الإنفاق.", "Say which department or project each request is charged to. Chosen when creating a request; shown in the spending report.")}
    actions={<Button size="sm" disabled={!canManage} data-testid="new-cost-center" title={!canManage ? L("تحتاج صلاحية إدارة الفروع", "Needs the branches permission") : undefined} onClick={() => setEditor(null)}><Plus className="size-4" aria-hidden />{L("مركز تكلفة", "Cost center")}</Button>}>
    <DataTable data={q.data} columns={columns} rowKey={(c) => c.id} isLoading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} exportName="company-cost-centers" empty={L("لا مراكز تكلفة بعد. أضف أول مركز ليظهر عند إنشاء الطلبات.", "No cost centers yet. Add one to choose it on requests.")} />
    <Note className="mt-3">{L("التعطيل لا يحذف المركز: يبقى على الطلبات السابقة ولا يظهر للطلبات الجديدة.", "Deactivating keeps the cost center on past requests; it is not offered for new ones.")}</Note>
    {editor !== undefined && <CostCenterDialog key={editor?.id ?? "new"} orgId={orgId} cc={editor} branches={branches.data ?? []} onClose={() => setEditor(undefined)} onSaved={() => { setEditor(undefined); void utils.org.costCenters.invalidate({ orgId }); }} />}
  </Section>;
}
