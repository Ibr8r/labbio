import { useEffect, useState } from "react";
import { toast } from "sonner";
import { History, Pencil, Power, Plus } from "lucide-react";
import { SITE_KINDS, SiteDetailsFields, SiteFacts, SiteHistoryList, useSiteKindLabel, type SiteDetails } from "@/pages/buyer/Sites";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, ErrorState, Field, Note, Section, SimpleSelect, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { CostCentersSection } from "./CostCenters";
import { CompanyHeader, EmirateField, orgCan, useOrg, useRegions, type BranchRow } from "./_shared";

type Opt = { value: string; label: string };
function BranchDialog({ orgId, branch, regions, regionsLoading, regionError, retryRegions, onOpenChange, onSaved }: {
  orgId: string; branch: BranchRow | null; regions: Opt[]; regionsLoading: boolean; regionError: unknown; retryRegions: () => void;
  onOpenChange: (v: boolean) => void; onSaved: () => void;
}) {
  const { L, t } = useI18n();
  const [name, setName] = useState(branch?.name ?? "");
  const [emirate, setEmirate] = useState(branch?.emirateCode ?? "");
  const [city, setCity] = useState(branch?.city ?? "");
  const [address, setAddress] = useState(branch?.address ?? "");
  const [phone, setPhone] = useState(branch?.phone ?? "");
  const [isActive, setIsActive] = useState(branch?.isActive ?? true);
  const [kind, setKind] = useState<string>(branch?.kind ?? "");
  const [area, setArea] = useState(branch?.area ?? "");
  const [details, setDetails] = useState<SiteDetails>((branch?.details ?? {}) as SiteDetails);
  const kindLabel = useSiteKindLabel();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const save = trpc.org.saveBranch.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (save.isPending) return;
    const next: Record<string, string> = {};
    if (name.trim().length < 2) next.name = L("أدخل اسم فرع لا يقل عن حرفين", "Enter a branch name of at least two characters");
    if (name.length > 200) next.name = L("الاسم أطول من الحد المسموح", "The name exceeds the allowed length");
    if (city.length > 100) next.city = L("المدينة أطول من الحد المسموح", "The city exceeds the allowed length");
    if (address.length > 500) next.address = L("العنوان أطول من الحد المسموح", "The address exceeds the allowed length");
    if (phone.length > 40) next.phone = L("الهاتف أطول من الحد المسموح", "The phone exceeds the allowed length");
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({ orgId, id: branch?.id, name: name.trim(), emirateCode: emirate || undefined, city: city.trim() || undefined, address: address.trim() || undefined, phone: phone.trim() || undefined, isActive, kind: (kind || undefined) as (typeof SITE_KINDS)[number] | undefined, area: area.trim() || undefined, details });
      toast.success(L("تم حفظ الفرع", "Branch saved")); onSaved();
    } catch { /* mutation onError reports the server error */ }
  }
  return <Dialog open onOpenChange={(v) => { if (!save.isPending) onOpenChange(v); }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"><DialogHeader><DialogTitle>{branch ? t("a.edit") : L("فرع جديد", "New branch")}</DialogTitle><DialogDescription>{L("بيانات الفرع لتنظيم الطلبات والمتابعة الداخلية.", "Branch details for organizing requests and internal follow-up.")}</DialogDescription></DialogHeader><form onSubmit={submit} className="space-y-4"><Field label={L("اسم الفرع", "Branch name")} htmlFor="branch-name" required error={errors.name}><Input id="branch-name" value={name} onChange={(e) => { setName(e.target.value); setErrors({}); }} maxLength={200} required disabled={save.isPending} /></Field><div className="grid gap-4 sm:grid-cols-2"><EmirateField id="branch-emirate" value={emirate} onChange={setEmirate} regions={regions} loading={regionsLoading} regionError={regionError} onRetry={retryRegions} /><Field label={L("المدينة (اختياري)", "City (optional)")} htmlFor="branch-city" error={errors.city}><Input id="branch-city" value={city} onChange={(e) => setCity(e.target.value)} maxLength={100} disabled={save.isPending} /></Field><Field label={L("الهاتف (اختياري)", "Phone (optional)")} htmlFor="branch-phone" error={errors.phone}><Input id="branch-phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} dir="ltr" className="text-start" disabled={save.isPending} /></Field></div><Field label={L("العنوان (اختياري)", "Address (optional)")} htmlFor="branch-address" error={errors.address}><Input id="branch-address" value={address} onChange={(e) => setAddress(e.target.value)} maxLength={500} disabled={save.isPending} /></Field><div className="grid gap-4 sm:grid-cols-2"><Field label={L("نوع الموقع (اختياري)", "Site type (optional)")}><SimpleSelect value={kind} onChange={setKind} placeholder={L("اختر", "Choose")} options={[{ value: "", label: "—" }, ...SITE_KINDS.map((k) => ({ value: k, label: kindLabel(k) }))]} ariaLabel={L("نوع الموقع", "Site type")} /></Field><Field label={L("المنطقة (اختياري)", "Area (optional)")} htmlFor="branch-area"><Input id="branch-area" value={area} onChange={(e) => setArea(e.target.value)} maxLength={200} disabled={save.isPending} /></Field></div><div className="rounded-lg border border-border p-3"><p className="mb-2 text-sm font-medium">{L("تفاصيل الموقع للمزوّدين", "Site details for providers")}</p><p className="mb-3 text-xs text-muted-foreground">{L("تظهر للمزوّد قبل الترسية بدون اسم الفرع أو عنوانه، فتأتي العروض أدق.", "Shown to providers before award without the branch name or address, for more accurate offers.")}</p><SiteDetailsFields value={details} onChange={setDetails} /></div>{branch ? <Tag tone={branch.isActive ? "green" : "neutral"}>{branch.isActive ? L("مفعّل — استخدم زر التعطيل في الجدول", "Active — use Deactivate in the table") : L("معطّل — استخدم زر إعادة التفعيل", "Inactive — use Reactivate")}</Tag> : <label htmlFor="branch-active" className="flex items-center gap-3 rounded-lg border border-border p-3 text-sm"><Switch id="branch-active" checked={isActive} onCheckedChange={setIsActive} disabled={save.isPending} /><span>{L("الفرع مفعّل ومتاح للاستخدام", "Branch active and available for use")}</span></label>}<Note>{L("لا تتوفر بيانات رمز مركز التكلفة أو ربط مركز تكلفة بالفرع في واجهة الخادم الحالية. حفظ الفرع لا يضبط مركز التكلفة.", "The current server API has no cost-center-code field or branch-to-cost-center assignment. Saving a branch does not set a cost center.")}</Note><DialogFooter className="gap-2"><Button type="button" variant="outline" disabled={save.isPending} onClick={() => onOpenChange(false)}>{t("a.cancel")}</Button><Button type="submit" disabled={save.isPending}>{save.isPending ? <Spinner /> : null}{t("a.save")}</Button></DialogFooter></form></DialogContent></Dialog>;
}

export default function Branches() {
  const { L, t } = useI18n();
  const { orgId, role } = useOrg();
  const utils = trpc.useUtils();
  const regionQuery = useRegions();
  const query = trpc.org.branches.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const [editor, setEditor] = useState<BranchRow | null | undefined>(undefined);
  const [deactivating, setDeactivating] = useState<BranchRow | null>(null);
  const [history, setHistory] = useState<BranchRow | null>(null);
  const canManage = orgCan(role, "branch");
  const save = trpc.org.saveBranch.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  function invalidate() { void utils.org.branches.invalidate({ orgId }); void utils.org.get.invalidate({ orgId }); }
  useEffect(() => { setEditor(undefined); setDeactivating(null); }, [orgId]);
  async function reactivate(branch: BranchRow) {
    if (!canManage || save.isPending) return;
    try {
      await save.mutateAsync({ orgId, id: branch.id, name: branch.name, emirateCode: branch.emirateCode ?? undefined, city: branch.city ?? undefined, address: branch.address ?? undefined, phone: branch.phone ?? undefined, isActive: true });
      toast.success(L("أُعيد تفعيل الفرع", "Branch reactivated")); invalidate();
    } catch { /* mutation onError reports the server error */ }
  }
  const regions = regionQuery.data?.filter((r) => r.kind === "emirate").map((r) => ({ value: r.code, label: L(r.nameAr, r.nameEn) })) ?? [];
  const emirateLabel = (code: string | null) => regions.find((r) => r.value === code)?.label ?? code ?? "—";
  const columns: Column<BranchRow>[] = [
    { key: "name", header: L("اسم الفرع", "Branch name"), cell: (b) => <span className="font-medium">{b.name}</span>, searchValue: (b) => b.name, sortValue: (b) => b.name },
    { key: "emirate", header: L("الإمارة", "Emirate"), cell: (b) => emirateLabel(b.emirateCode), searchValue: (b) => `${emirateLabel(b.emirateCode)} ${b.city ?? ""}` },
    { key: "site", header: L("الموقع", "Site"), cell: (b) => <SiteFacts kind={b.kind} details={b.details as SiteDetails} />, hideOnMobile: true },
    { key: "history", header: L("سجل الخدمات", "Service history"), cell: (b) => <Button variant="ghost" size="sm" onClick={() => setHistory(b)} data-testid="branch-history"><History className="size-4" />{L("السجل", "History")}</Button> },
    { key: "address", header: L("العنوان", "Address"), cell: (b) => <span className="block max-w-72 break-words">{b.address || "—"}</span>, searchValue: (b) => b.address ?? "", hideOnMobile: true },
    { key: "phone", header: L("الهاتف", "Phone"), cell: (b) => <span dir="ltr" className="inline-block text-start">{b.phone || "—"}</span>, searchValue: (b) => b.phone ?? "", hideOnMobile: true },
    { key: "active", header: t("a.status"), cell: (b) => <Tag tone={b.isActive ? "green" : "neutral"}>{b.isActive ? L("مفعّل", "Active") : L("معطّل", "Inactive")}</Tag>, searchValue: (b) => b.isActive ? L("مفعّل", "Active") : L("معطّل", "Inactive") },
    { key: "actions", header: t("a.actions"), cell: (b) => <div className="flex gap-1"><Button variant="ghost" size="icon" className="size-8" aria-label={`${t("a.edit")} ${b.name}`} disabled={!canManage || save.isPending} title={!canManage ? L("تحتاج صلاحية إدارة الفروع", "Branch-management permission required") : undefined} onClick={() => setEditor(b)}><Pencil className="size-4" /></Button>{b.isActive ? <Button variant="ghost" size="icon" className="size-8" aria-label={`${L("تعطيل", "Deactivate")} ${b.name}`} disabled={!canManage || save.isPending} title={!canManage ? L("تحتاج صلاحية إدارة الفروع", "Branch-management permission required") : L("تعطيل الفرع", "Deactivate branch")} onClick={() => setDeactivating(b)}><Power className="size-4 text-destructive" /></Button> : <Button variant="ghost" size="icon" className="size-8" aria-label={`${L("إعادة تفعيل", "Reactivate")} ${b.name}`} disabled={!canManage || save.isPending} title={!canManage ? L("تحتاج صلاحية إدارة الفروع", "Branch-management permission required") : L("إعادة تفعيل الفرع", "Reactivate branch")} onClick={() => void reactivate(b)}><Power className="size-4 text-teal" /></Button>}</div> },
  ];
  return <>
    <CompanyHeader title={t(inSupplierArea() ? "nav.branches" : "nav.branchesCost")} subtitle={L("نظّم فروع شركتك وبيانات التواصل لكل موقع.", "Organize your organization’s branches and contact details for each location.")} actions={<Button disabled={!canManage} title={!canManage ? L("إنشاء الفروع متاح للمالك والمدير فقط", "Only owners and managers can create branches") : undefined} onClick={() => setEditor(null)}><Plus className="size-4" aria-hidden />{L("إضافة فرع", "Add branch")}</Button>} />
    <Section><DataTable data={query.data} columns={columns} rowKey={(b) => b.id} isLoading={query.isLoading} error={query.error} onRetry={() => void query.refetch()} exportName="company-branches" filters={[{ key: "active", label: t("a.status"), options: [{ value: "active", label: L("مفعّل", "Active") }, { value: "inactive", label: L("معطّل", "Inactive") }], predicate: (b, v) => b.isActive === (v === "active") }]} emptyTitle={L("لا توجد فروع بعد", "No branches yet")} empty={L("أضف فرعاً لتنظيم الطلبات بحسب الموقع.", "Add a branch to organize requests by location.")} /></Section>
    <Note className="mt-5">{L("تختار الفرع عند إنشاء طلب الشركة، ويظهر في تقرير الإنفاق «حسب الفرع».", "You choose the branch on a company request; spending shows by branch in the report.")}</Note>
    <Note className="mt-3">{L("تعطيل الفرع يوقفه للاستخدام ولا يحذفه. يمكن إعادة تفعيله في أي وقت. حفظ الفرع وتسجيل التغييرات يتبع سجل التدقيق على الخادم.", "Deactivation makes the branch unavailable for use without deleting it. You can reactivate it later. Saves are recorded in the server audit log.")}</Note>
    {!inSupplierArea() && <div className="mt-6"><CostCentersSection orgId={orgId} canManage={canManage} /></div>}
    {editor !== undefined ? <BranchDialog key={editor?.id ?? "new"} orgId={orgId} branch={editor} regions={regions} regionsLoading={regionQuery.isLoading} regionError={regionQuery.error} retryRegions={() => void regionQuery.refetch()} onOpenChange={(v) => { if (!v) setEditor(undefined); }} onSaved={() => { invalidate(); setEditor(undefined); }} /> : null}
    {history && <BranchHistory orgId={orgId} branch={history} onClose={() => setHistory(null)} />}
    <ConfirmDialog open={Boolean(deactivating)} onOpenChange={(v) => { if (!v) setDeactivating(null); }} title={L("تعطيل الفرع؟", "Deactivate branch?")} description={L("لن يكون الفرع متاحاً للاستخدام في الطلبات الجديدة. لا تُحذف سجلاته، ويمكن إعادة تفعيله.", "The branch will be unavailable for new requests. Its records are retained and it can be reactivated.")} destructive pending={save.isPending} confirmDisabled={!canManage || !deactivating} onConfirm={() => { if (deactivating && canManage) save.mutate({ orgId, id: deactivating.id, name: deactivating.name, emirateCode: deactivating.emirateCode ?? undefined, city: deactivating.city ?? undefined, address: deactivating.address ?? undefined, phone: deactivating.phone ?? undefined, isActive: false }, { onSuccess: () => { toast.success(L("تم تعطيل الفرع", "Branch deactivated")); invalidate(); setDeactivating(null); } }); }} />
  </>;
}

/** Cost centers are for companies that buy; a merchant's branches page has none. */
function inSupplierArea() { return typeof window !== "undefined" && window.location.pathname.startsWith("/supplier"); }

function BranchHistory({ orgId, branch, onClose }: { orgId: string; branch: BranchRow; onClose: () => void }) {
  const { L } = useI18n();
  const q = trpc.site.branchHistory.useQuery({ orgId, branchId: branch.id });
  const base = inSupplierArea() ? "/supplier" : "/company";
  return <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="branch-history-dialog">
    <DialogHeader><DialogTitle>{L(`سجل الخدمات — ${branch.name}`, `Service history — ${branch.name}`)}</DialogTitle><DialogDescription>{L("طلبات الشركة ومشاريعها في هذا الفرع، مع المزوّد والضمان.", "The company's requests and projects at this branch, with the provider and warranty.")}</DialogDescription></DialogHeader>
    {q.isLoading ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data ? <SiteHistoryList data={q.data} base={base as "/company"} /> : null}
  </DialogContent></Dialog>;
}
