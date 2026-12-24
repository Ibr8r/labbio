import { useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { PackagePlus, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Field, Money, Note, Num, PageHeader, PrivacyNote, Section, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import type { RouterOutputs } from "../buyer/_shared";

type Row = RouterOutputs["sourcing"]["mine"][number];
type Line = { description: string; quantity: string; unit: string };
const pad = (n: number) => String(n).padStart(2, "0");
const localInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Provider workspace: buy the materials of my projects from merchants & suppliers on the platform. */
export default function Sourcing() {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const search = useSearch();
  const preset = new URLSearchParams(search).get("project");
  const q = trpc.sourcing.mine.useQuery();
  const [open, setOpen] = useState(Boolean(preset));
  const columns: Column<Row>[] = [
    { key: "title", header: L("الطلب", "Request"), cell: (r) => <div><p className="font-medium">{r.title}</p><p className="num text-xs text-muted-foreground">{r.requestNo}</p></div>, searchValue: (r) => `${r.title} ${r.requestNo}` },
    { key: "project", header: L("المشروع", "Project"), cell: (r) => r.project ? <Link href={`/provider/projects/${r.project.id}`} className="text-primary hover:underline" onClick={(e) => e.stopPropagation()}><Num>{r.project.projectNo}</Num></Link> : "—", searchValue: (r) => r.project?.projectNo ?? "" },
    { key: "kind", header: L("النوع", "Type"), cell: (r) => r.kind === "subcontract" ? <Tag tone="blue">{L("من الباطن", "Subcontract")}</Tag> : <Tag tone="teal">{L("مواد", "Materials")}</Tag>, searchValue: (r) => r.kind },
    { key: "status", header: t("a.status"), cell: (r) => <StatusBadge kind="request" status={r.status} />, searchValue: (r) => r.status },
    { key: "offers", header: L("العروض", "Offers"), cell: (r) => <Num>{r.offers}</Num>, sortValue: (r) => r.offers },
    { key: "deadline", header: L("آخر موعد", "Deadline"), cell: (r) => fmtDate(r.quotesDeadline, locale), sortValue: (r) => new Date(r.quotesDeadline).getTime() },
    { key: "awarded", header: L("قيمة الترسية", "Awarded"), cell: (r) => r.awarded ? <Money value={r.awarded} currency={r.currency} className="font-semibold" /> : "—", sortValue: (r) => Number(r.awarded ?? 0) },
  ];
  return <div className="space-y-6">
    <PageHeader title={L("التوريد من الموردين", "Sourcing from suppliers")} subtitle={L("اطلب مواد مشاريعك من التجار والموردين، أو أعطِ جزءاً من العمل لمزوّد آخر من الباطن؛ يتنافسون بأسماء مستعارة وتختار أنت.", "Request your projects' materials from merchants & suppliers, or give part of the work to another provider as a subcontract; they compete under aliases and you choose.")}
      actions={<Button onClick={() => setOpen(true)}><PackagePlus className="size-4" aria-hidden />{L("طلب جديد", "New request")}</Button>} />
    <PrivacyNote>{L("لا يعرف المورد أي مشروع أو عميل تخصه المواد، ولا يرى عميلك عمليات الشراء. تتم المقارنة والترسية من صفحة الطلب كأي طلب عادي.", "Suppliers never learn which project or client the materials are for, and your client never sees your purchasing. Compare and award from the request page like any request.")}</PrivacyNote>
    <Section>
      <DataTable data={q.data} columns={columns} rowKey={(r) => r.id} isLoading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} onRowClick={(r) => nav(`/app/requests/${r.id}`)} exportName="materials-sourcing"
        emptyTitle={L("لا توجد طلبات مواد بعد", "No materials requests yet")} empty={L("ابدأ من مشروع قيد التنفيذ واطلب المواد التي يحتاجها.", "Start from a live project and request the materials it needs.")} />
    </Section>
    <NewSourcingDialog open={open} onOpenChange={setOpen} projectId={preset} />
  </div>;
}

/** Project tab: materials committed against the contract value, and the project's sourcing requests. */
export function ProjectMaterialsPanel({ projectId }: { projectId: string }) {
  const { L, locale } = useI18n();
  const q = trpc.sourcing.forProject.useQuery({ projectId });
  const [open, setOpen] = useState(false);
  const d = q.data;
  if (!d) return null;
  return <Section title={L("المواد والتوريد", "Materials & sourcing")} description={L("ما التزمت به للموردين مقابل قيمة عقد المشروع. يظهر لك فقط.", "What you committed to suppliers against the project's contract value. Visible to you only.")}
    actions={d.canSource ? <Button onClick={() => setOpen(true)}><PackagePlus className="size-4" aria-hidden />{L("طلب مواد أو تعاقد من الباطن", "Materials or subcontract")}</Button> : undefined}>
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-xl border border-border bg-muted/30 p-4"><p className="text-xs text-muted-foreground">{L("قيمة العقد", "Contract value")}</p><p className="mt-1 text-xl font-bold">{d.contractValue ? <Money value={d.contractValue} currency={d.currency} /> : "—"}</p></div>
      <div className="rounded-xl border border-border bg-muted/30 p-4"><p className="text-xs text-muted-foreground">{L("مواد مرساة", "Materials awarded")}</p><p className="mt-1 text-xl font-bold"><Money value={d.materialsCommitted} currency={d.currency} /></p>{d.materialsSharePct != null && <p className="num text-xs text-muted-foreground">{d.materialsSharePct}% {L("من العقد", "of contract")}</p>}</div>
      {Number(d.subcontracted ?? 0) > 0 && <div className="rounded-xl border border-border bg-muted/30 p-4" data-testid="subcontracted"><p className="text-xs text-muted-foreground">{L("أعمال من الباطن مرساة", "Subcontracts awarded")}</p><p className="mt-1 text-xl font-bold"><Money value={d.subcontracted} currency={d.currency} /></p></div>}
      <div className="rounded-xl border border-border bg-muted/30 p-4"><p className="text-xs text-muted-foreground">{L("المتبقي قبل المصاريف الأخرى", "Left before other costs")}</p><p className={`mt-1 text-xl font-bold ${d.remaining && Number(d.remaining) < 0 ? "text-destructive" : ""}`}>{d.remaining ? <Money value={d.remaining} currency={d.currency} /> : "—"}</p></div>
    </div>
    {d.remaining && Number(d.remaining) < 0 && <Note className="mt-3" tone="warn">{L("تكلفة المواد تجاوزت قيمة العقد.", "Materials cost exceeds the contract value.")}</Note>}
    <ul className="mt-4 divide-y divide-border rounded-xl border border-border text-sm">
      {d.requests.length === 0 ? <li className="p-4 text-muted-foreground">{L("لا طلبات مواد لهذا المشروع.", "No materials requests for this project.")}</li> : d.requests.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2 p-3">
        <Link href={`/app/requests/${r.id}`} className="font-medium text-primary hover:underline">{r.title}</Link>
        {r.kind === "subcontract" && <Tag tone="blue">{L("من الباطن", "Subcontract")}</Tag>}
        <StatusBadge kind="request" status={r.status} />
        <span className="text-xs text-muted-foreground"><Num>{r.offers}</Num> {L("عروض", "offers")} · {fmtDate(r.quotesDeadline, locale)}</span>
        {r.orders.map((o) => <Tag key={o.id} tone="teal"><Num>{o.projectNo}</Num></Tag>)}
        <span className="ms-auto">{r.awarded ? <Money value={r.awarded} currency={r.currency} className="font-semibold" /> : "—"}</span>
      </li>)}
    </ul>
    <NewSourcingDialog open={open} onOpenChange={setOpen} projectId={projectId} />
  </Section>;
}

export function NewSourcingDialog({ open, onOpenChange, projectId }: { open: boolean; onOpenChange: (v: boolean) => void; projectId?: string | null }) {
  const { t, L, locale } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const projects = trpc.sourcing.projects.useQuery(undefined, { enabled: open });
  const cats = trpc.catalog.flat.useQuery(undefined, { enabled: open, staleTime: 300_000 });
  const regions = trpc.catalog.regions.useQuery(undefined, { enabled: open, staleTime: 300_000 });
  const [project, setProject] = useState(projectId ?? "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [type, setType] = useState<"supply" | "rental" | "service">("supply");
  const [mode, setMode] = useState<"rfq" | "sealed">("rfq");
  const [emirate, setEmirate] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [needBy, setNeedBy] = useState("");
  const [deadline, setDeadline] = useState(() => localInput(new Date(Date.now() + 3 * 86400_000)));
  const [lines, setLines] = useState<Line[]>([{ description: "", quantity: "1", unit: "unit" }]);
  const [tried, setTried] = useState(false);
  const publish = trpc.request.publish.useMutation({
    onSuccess: (r) => { onOpenChange(false); void utils.sourcing.invalidate(); toast.success(type === "service" ? L("نُشر طلب التعاقد من الباطن للمزوّدين المطابقين.", "Subcontract request published to matching providers.") : L("نُشر طلب المواد للموردين المطابقين.", "Materials request published to matching suppliers.")); nav(`/app/requests/${r.id}`); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const catOptions = useMemo(() => {
    const all = (cats.data ?? []).filter((c) => c.isActive);
    const byId = new Map(all.map((c) => [c.id, c]));
    return all.filter((c) => !all.some((x) => x.parentId === c.id)).map((c) => {
      const chain: string[] = []; let cur: typeof c | undefined = c;
      while (cur) { chain.unshift(locale === "ar" ? cur.nameAr : cur.nameEn); cur = cur.parentId ? byId.get(cur.parentId) : undefined; }
      return { id: c.id, label: chain.join(" › ") };
    }).sort((a, b) => a.label.localeCompare(b.label));
  }, [cats.data, locale]);
  const emirates = (regions.data ?? []).filter((r) => r.kind === "emirate");
  const proj = projects.data?.find((p) => p.id === project);
  function pickProject(id: string) {
    setProject(id);
    const p = projects.data?.find((x) => x.id === id);
    if (p) { if (!emirate && p.emirateCode) setEmirate(p.emirateCode); if (!city && p.city) setCity(p.city); if (!title) setTitle(L("طلب توريد مواد", "Materials supply request")); }
  }
  const dl = new Date(deadline);
  const errors = {
    project: !project ? L("اختر المشروع.", "Choose the project.") : null,
    title: title.trim().length < 5 ? L("5 أحرف على الأقل.", "At least 5 characters.") : null,
    description: description.trim().length < 20 ? L("20 حرفاً على الأقل: المواصفات، الماركات المقبولة، التسليم.", "At least 20 characters: specs, accepted brands, delivery.") : null,
    category: !categoryId ? L("اختر الفئة.", "Choose a category.") : null,
    emirate: !emirate ? L("اختر إمارة التسليم.", "Choose the delivery emirate.") : null,
    deadline: Number.isNaN(dl.getTime()) || dl.getTime() <= Date.now() + 3600_000 ? L("بعد ساعة على الأقل من الآن.", "At least one hour from now.") : null,
    lines: lines.some((l) => l.description.trim().length < 2 || !/^\d{1,10}(\.\d{1,4})?$/.test(l.quantity) || Number(l.quantity) <= 0) ? L("أكمل وصف كل بند وكمية صحيحة.", "Complete each line's description and a valid quantity.") : null,
  };
  const invalid = Object.values(errors).some(Boolean);
  function submit() {
    setTried(true);
    if (invalid) return;
    publish.mutate({
      title: title.trim(), description: description.trim(), categoryId, requestType: type, competitionMode: mode, currency: "AED", budgetVisible: false,
      emirateCode: emirate, city: city.trim() || undefined, privateAddress: address.trim() ? { line1: address.trim() } : undefined,
      executionMode: "onsite", urgency: "normal", startDate: needBy ? new Date(needBy) : undefined, quotesDeadline: dl,
      siteVisitRequired: false, allowPartialAward: lines.length > 1, visibility: "public",
      items: lines.map((l, i) => ({ description: l.description.trim(), quantity: l.quantity, unit: l.unit.trim() || "unit", alternativesAllowed: type !== "service", isMandatory: true, sortOrder: i })),
      fieldValues: [], invitedUserIds: [], attachmentIds: [], sourcingProjectId: project,
    });
  }
  const err = (k: keyof typeof errors) => (tried ? errors[k] : null);
  return <Dialog open={open} onOpenChange={(v) => { if (!publish.isPending) onOpenChange(v); }}>
    <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{type === "service" ? L("تعاقد من الباطن لجزء من المشروع", "Subcontract part of the project") : L("طلب مواد من الموردين", "Request materials from suppliers")}</DialogTitle>
        <DialogDescription>{type === "service" ? L("يصل الطلب لمزوّدي الخدمة الآخرين المطابقين فقط، دون اسم مشروعك أو عميلك. تبقى أنت المسؤول أمام عميلك عن العمل كاملاً، ويكون العقد مع المقاول من الباطن باسمك.", "Only other matching service providers receive it, without your project or client name. You stay responsible to your client for the whole work; the subcontract is in your name.") : L("يصل الطلب إلى التجار والموردين فقط، دون اسم مشروعك أو عميلك.", "Only merchants & suppliers receive it, without your project or client name.")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <Field label={L("المشروع", "Project")} required error={err("project")}>
          <Select value={project} onValueChange={pickProject}>
            <SelectTrigger className="w-full"><SelectValue placeholder={projects.isLoading ? L("جارٍ التحميل…", "Loading…") : L("اختر مشروعاً قيد التنفيذ", "Choose a live project")} /></SelectTrigger>
            <SelectContent>{(projects.data ?? []).map((p) => <SelectItem key={p.id} value={p.id}>{p.projectNo} — {p.title}</SelectItem>)}</SelectContent>
          </Select>
          {projects.data && projects.data.length === 0 && <p className="mt-1 text-xs text-muted-foreground">{L("لا مشاريع قيد التنفيذ لديك حالياً.", "You have no live projects right now.")}</p>}
        </Field>
        <Field label={L("عنوان الطلب", "Request title")} required error={err("title")} htmlFor="src-title"><Input id="src-title" maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label={L("المواصفات والتفاصيل", "Specifications & details")} required error={err("description")} htmlFor="src-desc" hint={L("لا تذكر اسم عميلك أو بيانات تواصل.", "Do not mention your client or contact details.")}><Textarea id="src-desc" rows={3} maxLength={8000} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={L("الفئة", "Category")} required error={err("category")} className="sm:col-span-3">
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger className="w-full"><SelectValue placeholder={L("اختر الفئة", "Choose a category")} /></SelectTrigger>
              <SelectContent className="max-h-72">{catOptions.map((c) => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label={L("النوع", "Type")}>
            <Select value={type} onValueChange={(v) => setType(v as "supply" | "rental" | "service")}><SelectTrigger className="w-full" data-testid="src-type"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="supply">{L("توريد", "Supply")}</SelectItem><SelectItem value="rental">{L("تأجير معدات", "Equipment rental")}</SelectItem><SelectItem value="service">{L("جزء من العمل (من الباطن)", "Part of the work (subcontract)")}</SelectItem></SelectContent></Select>
          </Field>
          <Field label={L("طريقة المنافسة", "Competition")}>
            <Select value={mode} onValueChange={(v) => setMode(v as "rfq" | "sealed")}><SelectTrigger className="w-full"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="rfq">{L("عروض أسعار", "Quotes (RFQ)")}</SelectItem><SelectItem value="sealed">{L("عروض مغلقة", "Sealed offers")}</SelectItem></SelectContent></Select>
          </Field>
          <Field label={L("آخر موعد للعروض", "Offers deadline")} required error={err("deadline")} htmlFor="src-dl"><Input id="src-dl" type="datetime-local" dir="ltr" className="num text-start" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></Field>
        </div>
        <Field label={L("البنود", "Lines")} required error={err("lines")}>
          <div className="space-y-2">
            {lines.map((l, i) => <div key={i} className="grid grid-cols-[1fr_6rem_6rem_auto] gap-2">
              <Input aria-label={L("وصف البند", "Line description")} placeholder={L("مثال: كابل نحاسي 4 مم²", "e.g. copper cable 4 mm²")} value={l.description} onChange={(e) => setLines((x) => x.map((y, j) => j === i ? { ...y, description: e.target.value } : y))} />
              <Input aria-label={L("الكمية", "Quantity")} dir="ltr" inputMode="decimal" className="num" value={l.quantity} onChange={(e) => setLines((x) => x.map((y, j) => j === i ? { ...y, quantity: e.target.value } : y))} />
              <Input aria-label={L("الوحدة", "Unit")} value={l.unit} onChange={(e) => setLines((x) => x.map((y, j) => j === i ? { ...y, unit: e.target.value } : y))} />
              <Button type="button" variant="ghost" size="icon" aria-label={L("حذف البند", "Remove line")} disabled={lines.length === 1} onClick={() => setLines((x) => x.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button>
            </div>)}
            <Button type="button" variant="outline" size="sm" disabled={lines.length >= 50} onClick={() => setLines((x) => [...x, { description: "", quantity: "1", unit: "unit" }])}><Plus className="size-4" aria-hidden />{L("إضافة بند", "Add line")}</Button>
          </div>
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={L("إمارة التسليم", "Delivery emirate")} required error={err("emirate")}>
            <Select value={emirate} onValueChange={setEmirate}><SelectTrigger className="w-full"><SelectValue placeholder={L("اختر", "Choose")} /></SelectTrigger><SelectContent>{emirates.map((r) => <SelectItem key={r.code} value={r.code}>{locale === "ar" ? r.nameAr : r.nameEn}</SelectItem>)}</SelectContent></Select>
          </Field>
          <Field label={L("المدينة", "City")} htmlFor="src-city"><Input id="src-city" maxLength={120} value={city} onChange={(e) => setCity(e.target.value)} /></Field>
          <Field label={L("مطلوب قبل", "Needed by")} htmlFor="src-need"><Input id="src-need" type="date" dir="ltr" className="num text-start" value={needBy} onChange={(e) => setNeedBy(e.target.value)} /></Field>
        </div>
        <Field label={L("عنوان التسليم (يظهر للمورد بعد الترسية فقط)", "Delivery address (shown to the supplier only after award)")} htmlFor="src-addr"><Input id="src-addr" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
        {proj && <p className="text-xs text-muted-foreground">{L("مرتبط داخلياً بالمشروع", "Linked internally to project")} <Num>{proj.projectNo}</Num></p>}
      </div>
      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={publish.isPending}>{t("a.cancel")}</Button>
        <Button onClick={submit} disabled={publish.isPending || (tried && invalid)}>{publish.isPending && <Spinner />}{type === "service" ? L("نشر للمزوّدين", "Publish to providers") : L("نشر للموردين", "Publish to suppliers")}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
