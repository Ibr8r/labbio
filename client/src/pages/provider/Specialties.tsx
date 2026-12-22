import { useEffect, useMemo, useRef, useState } from "react";
import { useActingProvider } from "@/components/app/HeaderMenus";
import { Link } from "wouter";
import { ChevronDown, ChevronLeft, ChevronRight, MapPin, Save, Search, Star, Tags, X } from "lucide-react";
import { toast } from "sonner";
import { SettingsTabs } from "@/components/app/SettingsTabs";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { providerBase, useMe } from "@/lib/me";
import { errMsg } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, ErrorState, Field, Note, Num, PageHeader, PageSkeleton, Section, SimpleSelect, Tag } from "@/components/app/ui";
import { useProviderCatalog, type Category } from "./_shared";

type OfferType = "service" | "sale" | "rental";
type SaleMode = "retail" | "wholesale" | "both";
type Spec = { categoryId: string; isPrimary: boolean; offerTypes: OfferType[]; saleMode: SaleMode | null; minOrderValue: string; capacityQty: string; capacityUnit: string; keywords: string[] };

const MAX = 60;
const MAX_PRIMARY = 3;
const NUM_RE = /^\d{1,12}(\.\d{1,4})?$/;

const blank = (categoryId: string, supplier: boolean): Spec => ({ categoryId, isPrimary: false, offerTypes: supplier ? ["sale"] : ["service"], saleMode: supplier ? "both" : null, minOrderValue: "", capacityQty: "", capacityUnit: "", keywords: [] });

/**
 * Specialties & coverage: which categories (main → sub → micro-specialty) the provider or supplier works in,
 * and for each: main vs additional activity, service / sale / rental, retail / wholesale, minimum order,
 * capacity and keywords. These drive the matching engine (who is notified of which request).
 */
export default function Specialties() {
  const { t, L, bi, locale } = useI18n();
  const me = useMe();
  const base = providerBase();
  const supplier = base === "/supplier";
  const acting = useActingProvider();
  const catalog = useProviderCatalog();
  const utils = trpc.useUtils();
  const q = trpc.provider.specialties.useQuery(undefined, { enabled: Boolean(acting) });
  const [specs, setSpecs] = useState<Spec[]>([]);
  const [areas, setAreas] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [dirty, setDirty] = useState(false);
  const loaded = useRef(false);

  useEffect(() => {
    if (!q.data || loaded.current) return;
    loaded.current = true;
    setSpecs(q.data.items.map((r) => ({
      categoryId: r.categoryId, isPrimary: r.isPrimary,
      // NULL (saved before specialties had attributes) means "offers everything": show it that way
      offerTypes: r.offerTypes === null ? ["service", "sale", "rental"] : r.offerTypes.filter((x): x is OfferType => ["service", "sale", "rental"].includes(x)),
      saleMode: r.saleMode ?? null,
      minOrderValue: r.minOrderValue ? String(Number(r.minOrderValue)) : "",
      capacityQty: r.capacityQty ? String(Number(r.capacityQty)) : "",
      capacityUnit: r.capacityUnit ?? "",
      keywords: r.keywords,
    })));
    setAreas(q.data.emirateCodes);
  }, [q.data]);

  const save = trpc.provider.saveSpecialties.useMutation({
    onSuccess: async (r) => {
      toast.success(L(`حُفظت ${r.count} تخصصات. ستصلك الطلبات المطابقة لها.`, `Saved ${r.count} specialties. Matching requests will reach you.`));
      setDirty(false);
      await Promise.all([utils.provider.specialties.invalidate(), utils.provider.profile.invalidate(), utils.request.opportunities.invalidate()]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const selected = useMemo(() => new Set(specs.map((s) => s.categoryId)), [specs]);
  const children = useMemo(() => {
    const m = new Map<string | null, Category[]>();
    for (const c of catalog.categories) {
      const k = c.parentId ?? null;
      if (!m.has(k)) m.set(k, []);
      m.get(k)!.push(c);
    }
    for (const list of m.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || a.path.localeCompare(b.path));
    return m;
  }, [catalog.categories]);

  const term = search.trim().toLowerCase();
  const results = useMemo(() => {
    if (term.length < 2) return [];
    return catalog.categories
      .filter((c) => c.level >= 2 && `${c.nameAr} ${c.nameEn} ${c.slug}`.toLowerCase().includes(term))
      .sort((a, b) => b.level - a.level || a.path.localeCompare(b.path))
      .slice(0, 40);
  }, [catalog.categories, term]);

  const edit = (fn: (s: Spec[]) => Spec[]) => { setSpecs(fn); setDirty(true); };
  const toggle = (id: string) => edit((cur) => {
    if (cur.some((s) => s.categoryId === id)) return cur.filter((s) => s.categoryId !== id);
    if (cur.length >= MAX) { toast.error(L(`الحد الأقصى ${MAX} تخصصاً`, `Maximum of ${MAX} specialties`)); return cur; }
    return [...cur, blank(id, supplier)];
  });
  const patch = (id: string, p: Partial<Spec>) => edit((cur) => cur.map((s) => (s.categoryId === id ? { ...s, ...p } : s)));
  const primaryCount = specs.filter((s) => s.isPrimary).length;

  const problems = specs.flatMap((s) => {
    const out: string[] = [];
    if (!s.offerTypes.length) out.push(s.categoryId);
    if (s.minOrderValue && !NUM_RE.test(s.minOrderValue)) out.push(s.categoryId);
    if (s.capacityQty && (!NUM_RE.test(s.capacityQty) || Number(s.capacityQty) <= 0)) out.push(s.categoryId);
    return out;
  });

  function submit() {
    if (!specs.length) { toast.error(L("اختر تخصصاً واحداً على الأقل", "Choose at least one specialty")); return; }
    if (!areas.length) { toast.error(L("اختر منطقة تغطية واحدة على الأقل", "Choose at least one coverage area")); return; }
    if (problems.length) { toast.error(L("راجع التخصصات المعلّمة بالأحمر", "Review the specialties marked in red")); return; }
    save.mutate({
      items: specs.map((s) => ({
        categoryId: s.categoryId, isPrimary: s.isPrimary, offerTypes: s.offerTypes,
        saleMode: s.offerTypes.includes("sale") ? s.saleMode : null,
        minOrderValue: s.minOrderValue ? Number(s.minOrderValue) : null,
        capacityQty: s.capacityQty ? Number(s.capacityQty) : null,
        capacityUnit: s.capacityQty ? s.capacityUnit || null : null,
        keywords: s.keywords,
      })),
      emirateCodes: areas,
    });
  }

  if (!me.data) return <PageSkeleton />;
  if (!acting)
    return (
      <EmptyState
        title={L("أكمل ملفك أولاً", "Complete your profile first")}
        hint={L("التخصصات تُضاف بعد إنشاء ملف المزود أو المورد.", "Specialties are added once your provider or supplier profile exists.")}
        action={<Button asChild><Link href={supplier ? "/supplier/register" : "/provider/profile"}>{L("إنشاء الملف", "Create profile")}</Link></Button>}
      />
    );
  if (q.isLoading || catalog.isLoading) return <PageSkeleton />;
  if (q.error || catalog.error) return <ErrorState error={q.error ?? catalog.error} onRetry={() => { void q.refetch(); catalog.retry(); }} />;
  const canEdit = q.data?.canEdit ?? false;
  const Chevron = locale === "ar" ? ChevronLeft : ChevronRight;

  const node = (c: Category, depth: number) => {
    const kids = children.get(c.id) ?? [];
    const isOpen = open.has(c.id);
    const chosenBelow = kids.length ? specs.filter((s) => catalog.byId.get(s.categoryId)?.path.startsWith(c.path + ".")).length : 0;
    return (
      <li key={c.id}>
        <div className={cn("flex items-center gap-2 rounded-md py-1.5 pe-2", depth === 0 ? "ps-1" : depth === 1 ? "ps-5" : "ps-10", selected.has(c.id) && "bg-teal/5")}>
          {kids.length ? (
            <button type="button" className="rounded p-1 hover:bg-muted" aria-expanded={isOpen} aria-label={`${isOpen ? L("طي", "Collapse") : L("توسيع", "Expand")}: ${bi(c)}`} onClick={() => setOpen((o) => { const n = new Set(o); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })}>
              {isOpen ? <ChevronDown className="size-4" aria-hidden /> : <Chevron className="size-4" aria-hidden />}
            </button>
          ) : <span className="w-6" aria-hidden />}
          {depth > 0 ? (
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
              <Checkbox checked={selected.has(c.id)} onCheckedChange={() => toggle(c.id)} disabled={!canEdit} />
              <span className={cn("truncate", depth === 1 && "font-medium")}>{bi(c)}</span>
              {depth === 1 && kids.length > 0 && <span className="text-xs text-muted-foreground">({L("كل الفرع", "whole branch")})</span>}
            </label>
          ) : (
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{bi(c)}</span>
          )}
          {chosenBelow > 0 && <Tag tone="teal"><Num>{chosenBelow}</Num></Tag>}
        </div>
        {isOpen && kids.length > 0 && <ul>{kids.map((k) => node(k, depth + 1))}</ul>}
      </li>
    );
  };

  return (
    <div className="space-y-6">
      <SettingsTabs className="!mb-0" />
      <PageHeader
        title={L("التخصصات ونطاق العمل", "Specialties & coverage")}
        subtitle={L(
          "اختر ما تعمل فيه بدقة — من الفئة الرئيسية حتى التخصص الدقيق — وحدّد لكل تخصص هل تقدّمه خدمةً أو بيعاً أو تأجيراً. نرسل لك الطلبات المطابقة فقط.",
          "Choose exactly what you work in — from main category down to micro-specialty — and say for each whether you offer it as a service, sale or rental. Only matching requests reach you."
        )}
        badge={<Tag tone="neutral"><Num>{specs.length}</Num> / <Num>{MAX}</Num></Tag>}
      />
      {!canEdit && <Note tone="warn">{L("يعدّل التخصصات مالك الشركة أو مديرها فقط.", "Only the company owner or manager can edit specialties.")}</Note>}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <Section title={L("اختر التخصصات", "Choose specialties")} description={L("ابحث أو تصفّح الشجرة. اختيار فرع كامل يشمل كل خدماته.", "Search or browse the tree. Choosing a whole branch covers all its services.")}>
          <div className="relative mb-3">
            <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={L("ابحث: سقالات، أسمنت، تكييف…", "Search: scaffolding, cement, AC…")} className="ps-9" aria-label={L("بحث التخصصات", "Search specialties")} />
          </div>
          {term.length >= 2 ? (
            results.length ? (
              <ul className="max-h-[28rem] space-y-1 overflow-y-auto">
                {results.map((c) => (
                  <li key={c.id}>
                    <label className="flex cursor-pointer items-start gap-2 rounded-md p-2 hover:bg-accent">
                      <Checkbox className="mt-0.5" checked={selected.has(c.id)} onCheckedChange={() => toggle(c.id)} disabled={!canEdit} />
                      <span className="min-w-0"><span className="block text-sm font-medium">{bi(c)}</span><span className="block text-xs text-muted-foreground">{catalog.categoryBreadcrumb(c.parentId)}</span></span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : <p className="py-6 text-center text-sm text-muted-foreground">{L("لا نتائج. جرّب كلمة أخرى أو تصفّح الشجرة.", "No results. Try another word or browse the tree.")}</p>
          ) : (
            <ul className="max-h-[28rem] overflow-y-auto">{(children.get(null) ?? []).map((c) => node(c, 0))}</ul>
          )}
        </Section>

        <div className="space-y-6">
          <Section
            title={L("تخصصاتك", "Your specialties")}
            description={L(`علّم حتى ${MAX_PRIMARY} أنشطة رئيسية بالنجمة؛ الباقي أنشطة إضافية.`, `Star up to ${MAX_PRIMARY} main activities; the rest are additional.`)}
          >
            {!specs.length ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{L("لم تختر أي تخصص بعد.", "No specialties chosen yet.")}</p>
            ) : (
              <ul className="space-y-3">
                {[...specs].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((s) => (
                  <SpecCard key={s.categoryId} spec={s} name={catalog.categoryName(s.categoryId)} crumb={catalog.categoryBreadcrumb(catalog.byId.get(s.categoryId)?.parentId)} canEdit={canEdit} primaryFull={primaryCount >= MAX_PRIMARY} invalid={problems.includes(s.categoryId)} onPatch={(p) => patch(s.categoryId, p)} onRemove={() => toggle(s.categoryId)} />
                ))}
              </ul>
            )}
          </Section>

          <Section title={L("مناطق التغطية", "Coverage areas")} description={L("الإمارات التي تخدمها أو تورّد إليها. الطلبات خارجها لا تصلك (إلا العمل عن بُعد).", "Emirates you serve or deliver to. Requests outside them don't reach you (except remote work).")}>
            <div className="flex flex-wrap gap-2">
              {catalog.emirates.map((e) => {
                const on = areas.includes(e.code);
                return (
                  <button key={e.code} type="button" disabled={!canEdit} aria-pressed={on} onClick={() => { setAreas((a) => (on ? a.filter((x) => x !== e.code) : [...a, e.code])); setDirty(true); }} className={cn("inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition-colors", on ? "border-teal bg-teal/10 text-teal-800 dark:text-teal-200" : "border-border hover:bg-muted")}>
                    <MapPin className="size-3.5" aria-hidden />{bi(e)}
                  </button>
                );
              })}
            </div>
          </Section>
        </div>
      </div>

      {canEdit && (
        <div className="sticky bottom-0 z-20 -mx-4 border-t border-border bg-background/95 backdrop-blur sm:-mx-6">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
            <p className="text-sm text-muted-foreground">
              <Num>{specs.length}</Num> {L("تخصص", "specialties")} · <Num>{primaryCount}</Num> {L("رئيسي", "main")} · <Num>{areas.length}</Num> {L("إمارة", "emirates")}
              {dirty && <span className="ms-2 text-amber-700 dark:text-amber-300">{L("تغييرات غير محفوظة", "Unsaved changes")}</span>}
            </p>
            <Button onClick={submit} disabled={save.isPending || !dirty}><Save className="size-4" aria-hidden />{L("حفظ التخصصات", "Save specialties")}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function SpecCard({ spec, name, crumb, canEdit, primaryFull, invalid, onPatch, onRemove }: { spec: Spec; name: string; crumb: string; canEdit: boolean; primaryFull: boolean; invalid: boolean; onPatch: (p: Partial<Spec>) => void; onRemove: () => void }) {
  const { L } = useI18n();
  const [kw, setKw] = useState("");
  const [more, setMore] = useState(false);
  const offer: Array<[OfferType, string]> = [["service", L("خدمة / تنفيذ", "Service")], ["sale", L("بيع / توريد", "Sale / supply")], ["rental", L("تأجير", "Rental")]];
  const addKw = () => {
    const parts = kw.split(/[,،]/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return;
    onPatch({ keywords: [...new Set([...spec.keywords, ...parts])].slice(0, 20) });
    setKw("");
  };
  return (
    <li className={cn("rounded-xl border p-3 sm:p-4", invalid ? "border-destructive/60" : spec.isPrimary ? "border-gold/60 bg-gold/5" : "border-border")}>
      <div className="flex items-start gap-2">
        <button type="button" disabled={!canEdit || (!spec.isPrimary && primaryFull)} aria-pressed={spec.isPrimary} title={spec.isPrimary ? L("نشاط رئيسي", "Main activity") : primaryFull ? L("وصلت للحد الأقصى للأنشطة الرئيسية", "Main activity limit reached") : L("اجعله نشاطاً رئيسياً", "Make it a main activity")} onClick={() => onPatch({ isPrimary: !spec.isPrimary })} className="rounded p-1 hover:bg-muted disabled:opacity-40">
          <Star className={cn("size-5", spec.isPrimary ? "fill-gold text-gold" : "text-muted-foreground")} aria-hidden />
          <span className="sr-only">{L("نشاط رئيسي", "Main activity")}</span>
        </button>
        <div className="min-w-0 flex-1">
          <p className="font-medium">{name}</p>
          {crumb && <p className="text-xs text-muted-foreground">{crumb}</p>}
        </div>
        {spec.isPrimary && <Tag tone="gold">{L("رئيسي", "Main")}</Tag>}
        <button type="button" disabled={!canEdit} onClick={onRemove} className="rounded p-1 hover:bg-muted" aria-label={`${L("إزالة", "Remove")}: ${name}`}><X className="size-4" aria-hidden /></button>
      </div>

      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={L("نوع العرض", "Offer type")}>
        {offer.map(([k, label]) => {
          const on = spec.offerTypes.includes(k);
          return <button key={k} type="button" disabled={!canEdit} aria-pressed={on} onClick={() => onPatch({ offerTypes: on ? spec.offerTypes.filter((x) => x !== k) : [...spec.offerTypes, k], ...(k === "sale" && !on && !spec.saleMode ? { saleMode: "both" as SaleMode } : {}) })} className={cn("rounded-full border px-3 py-1 text-xs font-medium", on ? "border-teal bg-teal text-white" : "border-border hover:bg-muted")}>{label}</button>;
        })}
        {!spec.offerTypes.length && <span className="text-xs text-destructive">{L("اختر نوعاً واحداً على الأقل", "Choose at least one")}</span>}
      </div>

      {spec.keywords.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {spec.keywords.map((k) => (
            <Tag key={k} tone="neutral">{k}{canEdit && <button type="button" aria-label={`${L("حذف", "Delete")} ${k}`} onClick={() => onPatch({ keywords: spec.keywords.filter((x) => x !== k) })}><X className="size-3" aria-hidden /></button>}</Tag>
          ))}
        </div>
      )}

      <button type="button" className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-teal-700 hover:underline dark:text-teal-300" aria-expanded={more} onClick={() => setMore((m) => !m)}>
        <Tags className="size-3.5" aria-hidden />{more ? L("إخفاء التفاصيل", "Hide details") : L("الكلمات المفتاحية، الحد الأدنى للطلب، الطاقة", "Keywords, minimum order, capacity")}
      </button>
      {more && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label={L("كلمات مفتاحية", "Keywords")} hint={L("علامات تجارية، مقاسات، مواد — افصل بفاصلة", "Brands, sizes, materials — comma separated")} className="sm:col-span-2">
            <div className="flex gap-2">
              <Input value={kw} disabled={!canEdit} maxLength={120} onChange={(e) => setKw(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addKw(); } }} placeholder={L("مثال: سقالات كويك لوك، كب لوك", "e.g. quick-lock, cup-lock")} />
              <Button type="button" variant="outline" disabled={!canEdit || !kw.trim()} onClick={addKw}>{L("إضافة", "Add")}</Button>
            </div>
          </Field>
          {spec.offerTypes.includes("sale") && (
            <Field label={L("قناة البيع", "Sales channel")}>
              <SimpleSelect value={spec.saleMode ?? "both"} onChange={(v) => onPatch({ saleMode: v as SaleMode })} disabled={!canEdit} options={[{ value: "retail", label: L("تجزئة", "Retail") }, { value: "wholesale", label: L("جملة", "Wholesale") }, { value: "both", label: L("جملة وتجزئة", "Both") }]} />
            </Field>
          )}
          <Field label={L("الحد الأدنى للطلب (درهم)", "Minimum order (AED)")} hint={L("الطلبات ذات الميزانية الأقل لا تصلك", "Requests with a lower budget won't reach you")} error={spec.minOrderValue && !NUM_RE.test(spec.minOrderValue) ? L("رقم غير صالح", "Invalid number") : null}>
            <Input inputMode="decimal" dir="ltr" value={spec.minOrderValue} disabled={!canEdit} onChange={(e) => onPatch({ minOrderValue: e.target.value.trim() })} placeholder="0" />
          </Field>
          <Field label={L("أقصى كمية للطلب الواحد", "Max quantity per order")} hint={L("اختياري — يرفع ترتيبك في الطلبات التي تغطيها", "Optional — ranks you higher where you cover the quantity")} error={spec.capacityQty && (!NUM_RE.test(spec.capacityQty) || Number(spec.capacityQty) <= 0) ? L("رقم غير صالح", "Invalid number") : null}>
            <div className="flex gap-2">
              <Input inputMode="decimal" dir="ltr" value={spec.capacityQty} disabled={!canEdit} onChange={(e) => onPatch({ capacityQty: e.target.value.trim() })} placeholder="5000" />
              <Input className="w-28" value={spec.capacityUnit} maxLength={40} disabled={!canEdit} onChange={(e) => onPatch({ capacityUnit: e.target.value })} placeholder={L("م³، طن، قطعة", "m³, t, pcs")} aria-label={L("الوحدة", "Unit")} />
            </div>
          </Field>
        </div>
      )}
    </li>
  );
}
