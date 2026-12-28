import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Archive, History, Home, MapPin, PenLine, Plus, RotateCcw } from "lucide-react";
import { EMIRATE_PLACES } from "@shared/places";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState, ErrorState, Field, Money, Note, PageHeader, Section, SimpleSelect, SkeletonRows, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtDate } from "@/lib/format";

export const SITE_KINDS = ["home", "villa", "apartment", "townhouse", "office", "shop", "warehouse", "building", "restaurant", "clinic", "school", "farm", "other"] as const;
export type SiteDetails = { areaSqm?: number; rooms?: number; bathrooms?: number; floors?: number; acUnits?: number; notes?: string };

export function useSiteKindLabel() {
  const { L } = useI18n();
  return (k: string | null | undefined) => (!k ? "" : ({
    home: L("منزل", "Home"), villa: L("فيلا", "Villa"), apartment: L("شقة", "Apartment"), townhouse: L("تاون هاوس", "Townhouse"), office: L("مكتب", "Office"),
    shop: L("محل", "Shop"), warehouse: L("مستودع", "Warehouse"), building: L("مبنى", "Building"), restaurant: L("مطعم", "Restaurant"), clinic: L("عيادة", "Clinic"),
    school: L("مدرسة", "School"), farm: L("مزرعة", "Farm"), other: L("أخرى", "Other"),
  } as Record<string, string>)[k] ?? k);
}

/** «فيلا · 450 م² · 5 غرف · 8 مكيفات»: what a site is, without its name or address. */
export function SiteFacts({ kind, details, className }: { kind?: string | null; details?: SiteDetails | null; className?: string }) {
  const { L } = useI18n();
  const kindLabel = useSiteKindLabel();
  const d = details ?? {};
  const parts = [
    kind ? kindLabel(kind) : null,
    d.areaSqm ? L(`${d.areaSqm} م²`, `${d.areaSqm} m²`) : null,
    d.rooms != null ? L(`${d.rooms} غرف`, `${d.rooms} rooms`) : null,
    d.bathrooms != null ? L(`${d.bathrooms} حمامات`, `${d.bathrooms} bathrooms`) : null,
    d.floors != null ? L(`${d.floors} طوابق`, `${d.floors} floors`) : null,
    d.acUnits != null ? L(`${d.acUnits} مكيفات`, `${d.acUnits} AC units`) : null,
  ].filter(Boolean);
  if (!parts.length && !d.notes) return null;
  return <div className={className} data-testid="site-facts">
    {parts.length > 0 && <div className="flex flex-wrap gap-1.5">{parts.map((p) => <Tag key={p as string} tone="teal">{p}</Tag>)}</div>}
    {d.notes && <p className="mt-1.5 text-xs text-muted-foreground">{d.notes}</p>}
  </div>;
}

export const emirateLabel = (code: string | null | undefined, L: (ar: string, en: string) => string) => {
  const e = EMIRATE_PLACES.find((x) => x.code === code);
  return e ? L(e.ar, e.en) : code ?? "";
};

const num = (v: string) => (v.trim() === "" ? undefined : Math.max(0, Math.round(Number(v))) || (v.trim() === "0" ? 0 : undefined));

/** The size fields shared by a personal site and a company branch. */
export function SiteDetailsFields({ value, onChange }: { value: SiteDetails; onChange: (v: SiteDetails) => void }) {
  const { L } = useI18n();
  const f = (k: keyof SiteDetails, label: string) => <Field label={label} htmlFor={`site-${k}`}>
    <Input id={`site-${k}`} inputMode="numeric" dir="ltr" value={value[k] == null ? "" : String(value[k])} onChange={(e) => onChange({ ...value, [k]: num(e.target.value) })} data-testid={`site-${k}`} />
  </Field>;
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
      {f("areaSqm", L("المساحة (م²)", "Area (m²)"))}
      {f("rooms", L("الغرف", "Rooms"))}
      {f("bathrooms", L("الحمامات", "Bathrooms"))}
      {f("floors", L("الطوابق", "Floors"))}
      {f("acUnits", L("عدد المكيفات", "AC units"))}
    </div>
    <Field label={L("ملاحظات للمزوّدين (اختياري)", "Notes for providers (optional)")} htmlFor="site-notes" hint={L("مثل: نوع المكيفات، وجود مصعد، مواقف. لا تكتب العنوان هنا.", "E.g. AC type, lift, parking. Do not write the address here.")}>
      <Textarea id="site-notes" rows={2} maxLength={500} value={value.notes ?? ""} onChange={(e) => onChange({ ...value, notes: e.target.value || undefined })} />
    </Field>
  </div>;
}

type Site = { id: string; name: string; kind: string | null; emirateCode: string | null; city: string | null; area: string | null; addressLine: string | null; details: SiteDetails; isActive: boolean; requestsCount: number };

function SiteDialog({ site, onClose }: { site: Site | null; onClose: () => void }) {
  const { t, L } = useI18n();
  const kindLabel = useSiteKindLabel();
  const utils = trpc.useUtils();
  const [name, setName] = useState(site?.name ?? "");
  const [kind, setKind] = useState<string>(site?.kind ?? "villa");
  const [emirateCode, setEmirate] = useState(site?.emirateCode ?? "");
  const [city, setCity] = useState(site?.city ?? "");
  const [area, setArea] = useState(site?.area ?? "");
  const [addressLine, setAddress] = useState(site?.addressLine ?? "");
  const [details, setDetails] = useState<SiteDetails>(site?.details ?? {});
  const save = trpc.site.save.useMutation({
    onSuccess: () => { toast.success(L("حُفظ الموقع", "Site saved")); void utils.site.invalidate(); onClose(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  return <Dialog open onOpenChange={(v) => { if (!v && !save.isPending) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="site-dialog">
      <DialogHeader><DialogTitle>{site ? L("تعديل الموقع", "Edit site") : L("موقع جديد", "New site")}</DialogTitle>
        <DialogDescription>{L("يُملأ المكان والتفاصيل تلقائياً عند اختيار الموقع في طلب جديد.", "The place and details fill in automatically when you pick this site in a new request.")}</DialogDescription></DialogHeader>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate({ id: site?.id, name, kind: kind as (typeof SITE_KINDS)[number], emirateCode: emirateCode || undefined, city: city || undefined, area: area || undefined, addressLine: addressLine || undefined, details }); }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={L("اسم الموقع", "Site name")} required htmlFor="site-name" hint={L("لك فقط، مثل «فيلا جميرا»", "Only for you, e.g. «Jumeirah villa»")}>
            <Input id="site-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required minLength={2} data-testid="site-name" />
          </Field>
          <Field label={L("النوع", "Type")} required>
            <SimpleSelect value={kind} onChange={setKind} options={SITE_KINDS.map((k) => ({ value: k, label: kindLabel(k) }))} ariaLabel={L("النوع", "Type")} />
          </Field>
          <Field label={L("الإمارة", "Emirate")}>
            <SimpleSelect value={emirateCode} onChange={setEmirate} placeholder={L("اختر", "Choose")} options={EMIRATE_PLACES.map((e) => ({ value: e.code, label: L(e.ar, e.en) }))} ariaLabel={L("الإمارة", "Emirate")} />
          </Field>
          <Field label={L("المدينة", "City")} htmlFor="site-city"><Input id="site-city" value={city} onChange={(e) => setCity(e.target.value)} maxLength={120} /></Field>
          <Field label={L("المنطقة", "Area")} htmlFor="site-area" className="sm:col-span-2"><Input id="site-area" value={area} onChange={(e) => setArea(e.target.value)} maxLength={200} /></Field>
          <Field label={L("العنوان التفصيلي", "Street address")} htmlFor="site-address" className="sm:col-span-2" hint={L("خاص: يظهر للمزوّد بعد الترسية أو بعد حجز زيارة الموقع فقط.", "Private: shown to a provider only after award or a booked site visit.")}>
            <Input id="site-address" value={addressLine} onChange={(e) => setAddress(e.target.value)} maxLength={300} />
          </Field>
        </div>
        <SiteDetailsFields value={details} onChange={setDetails} />
        <div className="flex justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={save.isPending}>{t("a.cancel")}</Button>
          <Button type="submit" disabled={save.isPending} data-testid="site-save">{save.isPending && <Spinner />}{L("حفظ", "Save")}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>;
}

type History = { requests: Array<{ id: string; requestNo: string | null; title: string; status: string; createdAt: Date; hasProject: boolean; category: { nameAr: string; nameEn: string } | null }>; projects: Array<{ id: string; projectNo: string | null; title: string; status: string; createdAt: Date; provider: string | null; total: string | null; currency: string; warranty: { months: number | null; endsAt: Date | null; active: boolean; daysLeft: number | null } }> };

/** The work done at a site (personal) or a branch (company): projects first, then requests without a project. */
export function SiteHistoryList({ data, base }: { data: History; base: "/app" | "/company" }) {
  const { t, L, locale } = useI18n();
  if (!data.requests.length) return <EmptyState icon={<History className="size-6" />} title={L("لا أعمال بعد في هذا الموقع", "No work at this site yet")} hint={L("اختر الموقع عند إنشاء طلب لتظهر أعماله هنا.", "Pick this site when making a request to see its work here.")} />;
  const open = data.requests.filter((r) => !r.hasProject);
  return <div className="space-y-4" data-testid="site-history">
    {data.projects.length > 0 && <div>
      <p className="mb-2 text-sm font-semibold">{L("الأعمال المنفذة", "Work done")} · <span dir="ltr">{data.projects.length}</span></p>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {data.projects.map((p) => <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
          <div className="min-w-0">
            <Link href={`${base}/projects/${p.id}`} className="font-medium text-primary hover:underline">{p.title}</Link>
            <p className="text-xs text-muted-foreground">{p.provider ?? "—"} · {fmtDate(p.createdAt, locale)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {p.total && <Money value={p.total} currency={p.currency} className="text-xs" />}
            <StatusBadge kind="project" status={p.status} />
            {p.warranty.months ? (p.warranty.active ? <Tag tone="green">{L(`ضمان حتى ${fmtDate(p.warranty.endsAt, locale)}`, `Warranty to ${fmtDate(p.warranty.endsAt, locale)}`)}</Tag> : p.warranty.endsAt ? <Tag>{L("انتهى الضمان", "Warranty ended")}</Tag> : null) : null}
          </div>
        </li>)}
      </ul>
    </div>}
    {open.length > 0 && <div>
      <p className="mb-2 text-sm font-semibold">{L("طلبات أخرى", "Other requests")} · <span dir="ltr">{open.length}</span></p>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {open.map((r) => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
          <Link href={`${base}/requests/${r.id}`} className="min-w-0 truncate font-medium text-primary hover:underline">{r.title}</Link>
          <div className="flex items-center gap-2"><span className="text-xs text-muted-foreground">{fmtDate(r.createdAt, locale)}</span><StatusBadge kind="request" status={r.status} /></div>
        </li>)}
      </ul>
    </div>}
  </div>;
}

function HistoryDialog({ site, onClose }: { site: Site; onClose: () => void }) {
  const { L } = useI18n();
  const q = trpc.site.history.useQuery({ id: site.id });
  return <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="site-history-dialog">
      <DialogHeader><DialogTitle>{L(`سجل الخدمات — ${site.name}`, `Service history — ${site.name}`)}</DialogTitle>
        <DialogDescription>{L("كل الطلبات والمشاريع في هذا الموقع، مع المزوّد والضمان.", "Every request and project at this site, with the provider and warranty.")}</DialogDescription></DialogHeader>
      {q.isLoading ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data ? <SiteHistoryList data={q.data} base="/app" /> : null}
    </DialogContent>
  </Dialog>;
}

export default function SitesPage() {
  const { t, L } = useI18n();
  const [archived, setArchived] = useState(false);
  const q = trpc.site.mine.useQuery({ includeArchived: archived });
  const utils = trpc.useUtils();
  const [edit, setEdit] = useState<Site | null | "new">(null);
  const [history, setHistory] = useState<Site | null>(null);
  const setActive = trpc.site.setActive.useMutation({ onSuccess: () => void utils.site.invalidate(), onError: (e) => toast.error(errMsg(e, t)) });
  const rows = (q.data ?? []) as Site[];
  return <div>
    <PageHeader title={L("مواقعي", "My sites")} subtitle={L("احفظ منزلك أو فيلتك أو مكتبك مرة واحدة مع تفاصيله، واختره عند كل طلب. هنا تجد سجل الأعمال والضمانات لكل موقع.", "Save your home, villa or office once with its details and pick it in every request. Each site keeps its history of work and warranties.")}
      actions={<Button onClick={() => setEdit("new")} data-testid="site-new"><Plus className="size-4" />{L("موقع جديد", "New site")}</Button>} />
    <Note tone="privacy" className="mb-4">{L("المزوّد يرى نوع الموقع ومساحته فقط قبل الترسية، ولا يرى اسمه أو عنوانه.", "Before award a provider sees only the type and size of a site, never its name or address.")}</Note>
    <Section title={L("المواقع", "Sites")} actions={<Button variant="ghost" size="sm" onClick={() => setArchived((v) => !v)}>{archived ? L("إخفاء المؤرشفة", "Hide archived") : L("عرض المؤرشفة", "Show archived")}</Button>}>
      {q.isLoading ? <SkeletonRows rows={3} /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !rows.length
        ? <EmptyState icon={<Home className="size-6" />} title={L("لم تحفظ أي موقع بعد", "No saved sites yet")} hint={L("أضف موقعك الأول ليُملأ تلقائياً في طلباتك القادمة.", "Add your first site so your next requests fill in by themselves.")} action={<Button onClick={() => setEdit("new")}><Plus className="size-4" />{L("موقع جديد", "New site")}</Button>} />
        : <ul className="grid gap-3 md:grid-cols-2" data-testid="sites-list">
          {rows.map((s) => <li key={s.id} className="rounded-lg border border-border p-4" data-testid="site-card">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="font-semibold">{s.name} {!s.isActive && <Tag className="ms-1">{L("مؤرشف", "Archived")}</Tag>}</p>
                <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground"><MapPin className="size-3.5" />{[emirateLabel(s.emirateCode, L), s.city, s.area].filter(Boolean).join(" · ") || "—"}</p>
              </div>
              <Tag tone="blue">{L(`${s.requestsCount} طلب`, `${s.requestsCount} requests`)}</Tag>
            </div>
            <SiteFacts kind={s.kind} details={s.details} className="mt-3" />
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setHistory(s)} data-testid="site-history-open"><History className="size-4" />{L("سجل الخدمات", "Service history")}</Button>
              {s.isActive && <Button size="sm" variant="ghost" onClick={() => setEdit(s)}><PenLine className="size-4" />{L("تعديل", "Edit")}</Button>}
              <Button size="sm" variant="ghost" disabled={setActive.isPending} onClick={() => setActive.mutate({ id: s.id, active: !s.isActive })}>
                {s.isActive ? <><Archive className="size-4" />{L("أرشفة", "Archive")}</> : <><RotateCcw className="size-4" />{L("استعادة", "Restore")}</>}
              </Button>
            </div>
          </li>)}
        </ul>}
    </Section>
    {edit && <SiteDialog site={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
    {history && <HistoryDialog site={history} onClose={() => setHistory(null)} />}
  </div>;
}

/** Pick one of my saved sites for a personal request; picking fills the place. Shown only when signed in. */
export function SitePicker({ value, onPick, className }: { value: string; onPick: (site: { id: string; emirateCode: string | null; city: string | null; area: string | null } | null) => void; className?: string }) {
  const { L } = useI18n();
  const q = trpc.site.mine.useQuery(undefined, { staleTime: 60_000, retry: false });
  const rows = (q.data ?? []) as Site[];
  if (!q.data) return null;
  return <div className={className} data-testid="site-picker">
    {rows.length ? <div className="flex flex-wrap items-center gap-2">
      <select value={value} onChange={(e) => onPick(rows.find((r) => r.id === e.target.value) ?? null)} className="h-10 max-w-full rounded-lg border border-input bg-card px-2 text-sm" aria-label={L("من مواقعي", "From my sites")} data-testid="site-select">
        <option value="">{L("بدون موقع محفوظ", "No saved site")}</option>
        {rows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
      </select>
      {value && <SiteFacts kind={rows.find((r) => r.id === value)?.kind} details={rows.find((r) => r.id === value)?.details} />}
    </div> : null}
    <p className="mt-1 text-[11px] text-muted-foreground">{value ? L("يُرسل العنوان المحفوظ للمزوّد بعد الترسية فقط، ويرى المزوّد نوع الموقع ومساحته.", "The saved address goes to the provider only after award; providers see the site's type and size.") : <><Link href="/app/sites" className="font-medium text-teal underline underline-offset-4">{L("مواقعي", "My sites")}</Link> — {L("احفظ موقعك مرة واحدة ليُملأ تلقائياً.", "save your place once to fill it in automatically.")}</>}</p>
  </div>;
}
