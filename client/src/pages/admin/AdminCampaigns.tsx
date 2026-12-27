import { useState } from "react";
import { CalendarRange, Save, Sun } from "lucide-react";
import { toast } from "sonner";
import { EMIRATE_PLACES } from "@shared/places";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate, fromLocalInput, toLocalInput } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { EmptyState, ErrorState, Field, Note, PageHeader, Section, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { CapGate } from "./_shared";

type Cat = { id: string; nameAr: string; nameEn: string };
type Form = { id?: string; titleAr: string; titleEn: string; bodyAr: string; bodyEn: string; category: Cat | null; emirates: string[]; startsAt: string; endsAt: string; active: boolean };
const blank = (): Form => ({ titleAr: "", titleEn: "", bodyAr: "", bodyEn: "", category: null, emirates: [], startsAt: toLocalInput(new Date()), endsAt: toLocalInput(new Date(Date.now() + 30 * 86_400_000)), active: true });

/** The service a campaign is about: search the catalog and pick one (or none = any service). */
function ServicePick({ value, onChange }: { value: Cat | null; onChange: (c: Cat | null) => void }) {
  const { L, locale } = useI18n();
  const [q, setQ] = useState("");
  const res = trpc.catalog.search.useQuery({ q: q.trim(), limit: 8 }, { enabled: q.trim().length >= 2 });
  if (value) return <div className="flex items-center gap-2"><Tag tone="teal">{locale === "ar" ? value.nameAr : value.nameEn}</Tag><Button type="button" size="sm" variant="ghost" onClick={() => onChange(null)}>{L("تغيير", "Change")}</Button></div>;
  return <div className="space-y-1">
    <Input id="camp-cat" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("ابحث عن خدمة، مثل: تنظيف مكيفات", "Search a service, e.g. AC cleaning")} />
    {(res.data ?? []).length > 0 && <ul className="max-h-48 overflow-auto rounded-lg border border-border text-sm">
      {res.data!.map((c) => <li key={c.id}><button type="button" className="w-full px-3 py-1.5 text-start hover:bg-muted" onClick={() => { onChange({ id: c.id, nameAr: c.nameAr, nameEn: c.nameEn }); setQ(""); }}>{locale === "ar" ? c.nameAr : c.nameEn}</button></li>)}
    </ul>}
  </div>;
}

function CampaignsContent() {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const list = trpc.campaign.list.useQuery();
  const [f, setF] = useState<Form>(blank);
  const save = trpc.campaign.save.useMutation({
    onSuccess: () => { toast.success(f.id ? L("حُفظت الحملة", "Campaign saved") : L("أُنشئت الحملة", "Campaign created")); setF(blank()); void utils.campaign.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const startsAt = fromLocalInput(f.startsAt), endsAt = fromLocalInput(f.endsAt);
    if (!startsAt || !endsAt) { toast.error(L("أدخل تاريخَي البداية والنهاية", "Enter the start and end dates")); return; }
    save.mutate({ id: f.id, titleAr: f.titleAr, titleEn: f.titleEn, bodyAr: f.bodyAr, bodyEn: f.bodyEn, categoryId: f.category?.id ?? null, emirates: f.emirates.length ? f.emirates : null, startsAt, endsAt, active: f.active });
  };
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  return (
    <div className="space-y-5" data-testid="admin-campaigns">
      <PageHeader title={L("حملات المواسم في «حارتي»", "Seasonal campaigns in «My neighbourhood»")} subtitle={L("مثل «تنظيف المكيفات قبل الصيف»: تظهر للناس في «حارتي» مع الطلبات الجماعية القريبة في الخدمة نفسها.", "E.g. «AC cleaning before summer»: shown to people in «My neighbourhood» with the nearby group requests in that service.")} />
      <Section title={f.id ? L("تعديل حملة", "Edit campaign") : L("حملة جديدة", "New campaign")}>
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={submit}>
          <Field label={L("العنوان بالعربية", "Title in Arabic")} htmlFor="camp-tar"><Input id="camp-tar" value={f.titleAr} onChange={(e) => set({ titleAr: e.target.value })} required minLength={3} maxLength={160} /></Field>
          <Field label={L("العنوان بالإنجليزية", "Title in English")} htmlFor="camp-ten"><Input id="camp-ten" dir="ltr" value={f.titleEn} onChange={(e) => set({ titleEn: e.target.value })} required minLength={3} maxLength={160} /></Field>
          <Field label={L("الوصف بالعربية (اختياري)", "Description in Arabic (optional)")} htmlFor="camp-bar"><Textarea id="camp-bar" rows={2} value={f.bodyAr} onChange={(e) => set({ bodyAr: e.target.value })} maxLength={1000} /></Field>
          <Field label={L("الوصف بالإنجليزية (اختياري)", "Description in English (optional)")} htmlFor="camp-ben"><Textarea id="camp-ben" dir="ltr" rows={2} value={f.bodyEn} onChange={(e) => set({ bodyEn: e.target.value })} maxLength={1000} /></Field>
          <Field label={L("الخدمة (اختياري: دونها تشمل كل الخدمات)", "Service (optional: none = any service)")} htmlFor="camp-cat"><ServicePick value={f.category} onChange={(c) => set({ category: c })} /></Field>
          <fieldset className="space-y-1.5"><legend className="text-sm font-medium">{L("الإمارات (دون اختيار: كل الإمارات)", "Emirates (none = all)")}</legend>
            <div className="flex flex-wrap gap-3">{EMIRATE_PLACES.map((e) => <label key={e.code} className="flex min-h-8 items-center gap-1.5 text-sm"><Checkbox checked={f.emirates.includes(e.code)} onCheckedChange={(v) => set({ emirates: v ? [...f.emirates, e.code] : f.emirates.filter((x) => x !== e.code) })} />{L(e.ar, e.en)}</label>)}</div>
          </fieldset>
          <Field label={L("تبدأ", "Starts")} htmlFor="camp-start"><Input id="camp-start" type="datetime-local" value={f.startsAt} onChange={(e) => set({ startsAt: e.target.value })} required /></Field>
          <Field label={L("تنتهي", "Ends")} htmlFor="camp-end"><Input id="camp-end" type="datetime-local" value={f.endsAt} onChange={(e) => set({ endsAt: e.target.value })} required /></Field>
          <label className="flex min-h-8 items-center gap-2 text-sm"><Checkbox checked={f.active} onCheckedChange={(v) => set({ active: Boolean(v) })} />{L("مفعّلة", "Active")}</label>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={save.isPending} data-testid="camp-save">{save.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}{f.id ? L("حفظ التعديل", "Save changes") : L("إنشاء الحملة", "Create campaign")}</Button>
            {f.id && <Button type="button" variant="ghost" onClick={() => setF(blank())}>{L("إلغاء التعديل", "Cancel editing")}</Button>}
          </div>
        </form>
      </Section>
      <Section title={L("الحملات", "Campaigns")}>
        {list.isLoading ? <SkeletonRows rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length ? <EmptyState icon={<Sun className="size-6" aria-hidden />} title={L("لا توجد حملات بعد", "No campaigns yet")} /> : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {list.data.map((c) => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5" data-testid="camp-row">
              <div className="min-w-0">
                <p className="font-medium">{locale === "ar" ? c.titleAr : c.titleEn}</p>
                <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <CalendarRange className="size-3.5" aria-hidden />{fmtDate(c.startsAt, locale)} — {fmtDate(c.endsAt, locale)}
                  {c.category && <Tag>{locale === "ar" ? c.category.nameAr : c.category.nameEn}</Tag>}
                  <span>{c.emirates?.length ? c.emirates.map((x) => { const e = EMIRATE_PLACES.find((p) => p.code === x); return e ? L(e.ar, e.en) : x; }).join("، ") : L("كل الإمارات", "All emirates")}</span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Tag tone={c.running ? "green" : "neutral"}>{c.running ? L("جارية", "Running") : !c.active ? L("موقوفة", "Stopped") : new Date(c.startsAt) > new Date() ? L("قادمة", "Upcoming") : L("انتهت", "Ended")}</Tag>
                <Button size="sm" variant="outline" onClick={() => setF({ id: c.id, titleAr: c.titleAr, titleEn: c.titleEn, bodyAr: c.bodyAr ?? "", bodyEn: c.bodyEn ?? "", category: c.category, emirates: c.emirates ?? [], startsAt: toLocalInput(c.startsAt), endsAt: toLocalInput(c.endsAt), active: c.active })}>{L("تعديل", "Edit")}</Button>
              </div>
            </li>)}
          </ul>
        )}
      </Section>
      <Note>{L("الحملة لا تَعِد بسعر ولا بخصم: المزوّدون يتنافسون بعروضهم كالمعتاد.", "A campaign promises no price or discount: providers still compete with offers.")}</Note>
    </div>
  );
}

export default function AdminCampaigns() {
  return <CapGate cap="settings.manage"><CampaignsContent /></CapGate>;
}
