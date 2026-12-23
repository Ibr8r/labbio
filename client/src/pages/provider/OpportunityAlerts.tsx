import { useState } from "react";
import { toast } from "sonner";
import { BellRing, Trash2 } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtNum } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Note, SimpleSelect, Tag } from "@/components/app/ui";
import { useProviderCatalog } from "./_shared";

/**
 * Saved opportunity alerts for the account in use. A new matched opportunity that fits an alert arrives as a
 * highlighted notice; «only my alerts» mutes the other matched notices (the list below still shows everything).
 * The form starts from the filters chosen on the page.
 */
export function OpportunityAlerts({ category, emirate }: { category: string; emirate: string }) {
  const { L } = useI18n();
  const catalog = useProviderCatalog();
  const utils = trpc.useUtils();
  const q = trpc.opportunityAlerts.list.useQuery(undefined, { staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [cat, setCat] = useState(category);
  const [em, setEm] = useState(emirate);
  const [min, setMin] = useState("");
  const refresh = () => void utils.opportunityAlerts.list.invalidate();
  const save = trpc.opportunityAlerts.save.useMutation({
    onSuccess: () => { toast.success(L("حُفظ التنبيه", "Alert saved")); setOpen(false); setName(""); setMin(""); refresh(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const remove = trpc.opportunityAlerts.remove.useMutation({ onSuccess: refresh, onError: (e) => toast.error(errMsg(e)) });
  const only = trpc.opportunityAlerts.setAlertsOnly.useMutation({ onSuccess: refresh, onError: (e) => toast.error(errMsg(e)) });
  const items = q.data?.items ?? [];
  const begin = () => {
    setCat(category); setEm(emirate);
    setName([category ? catalog.categoryName(category) : "", emirate ? catalog.regionName(emirate) : ""].filter(Boolean).join(" · "));
    setOpen(true);
  };
  const describe = (a: (typeof items)[number]) => [
    a.categoryIds.length ? a.categoryIds.map((c) => catalog.categoryName(c)).join("، ") : L("كل تخصصاتك", "All your specialties"),
    a.emirateCodes.length ? a.emirateCodes.map((c) => catalog.regionName(c)).join("، ") : L("كل مناطقك", "All your areas"),
    a.minBudget ? `${L("ميزانية معلنة من", "Shown budget from")} ${fmtNum(Number(a.minBudget))} AED` : null,
  ].filter(Boolean).join(" · ");

  return (
    <section className="surface mb-5 p-4" data-testid="opp-alerts">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <BellRing className="hidden size-5 shrink-0 text-muted-foreground sm:block" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{L("تنبيهات الفرص", "Opportunity alerts")}</p>
          <p className="text-xs text-muted-foreground">{L("احفظ ما يهمك (تصنيف، إمارة، ميزانية)، فيصلك إشعار مميّز عندما تنزل فرصة تطابقه.", "Save what matters to you (category, emirate, budget) and get a highlighted notice when a matching opportunity arrives.")}</p>
        </div>
        {!open && items.length < 10 && <Button size="sm" variant="outline" className="self-start sm:self-auto" onClick={begin} data-testid="opp-alert-new">{category || emirate ? L("احفظ هذه المرشحات كتنبيه", "Save these filters as an alert") : L("تنبيه جديد", "New alert")}</Button>}
      </div>

      {open && (
        <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="opp-alert-form">
          <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("اسم التنبيه", "Alert name")}</span>
            <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder={L("مثلاً: تكييف دبي", "e.g. AC in Dubai")} data-testid="opp-alert-name" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("التصنيف", "Category")}</span>
            <SimpleSelect value={cat} onChange={setCat} options={catalog.categoryOptions()} placeholder={L("كل تخصصاتي", "All my specialties")} ariaLabel={L("التصنيف", "Category")} /></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("الإمارة", "Emirate")}</span>
            <SimpleSelect value={em} onChange={setEm} options={catalog.regionOptions()} placeholder={L("كل مناطقي", "All my areas")} ariaLabel={L("الإمارة", "Emirate")} /></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("ميزانية معلنة من (AED، اختياري)", "Shown budget from (AED, optional)")}</span>
            <Input value={min} inputMode="numeric" dir="ltr" onChange={(e) => setMin(e.target.value.replace(/[^\d]/g, "").slice(0, 12))} data-testid="opp-alert-min" /></label>
          <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-4">{L("شرط الميزانية يطابق فقط الطلبات التي أظهر صاحبها ميزانيته. لا يصلك تنبيه إلا عن فرص تطابق تخصصاتك ومناطقك أصلاً.", "The budget condition only matches requests whose owner shows the budget. Alerts only cover opportunities that already match your specialties and areas.")}</p>
          <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4">
            <Button size="sm" disabled={name.trim().length < 2 || save.isPending} onClick={() => save.mutate({ name: name.trim(), categoryIds: cat ? [cat] : [], emirateCodes: em ? [em] : [], minBudget: min || null })} data-testid="opp-alert-save">{L("حفظ التنبيه", "Save alert")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{L("إلغاء", "Cancel")}</Button>
          </div>
        </div>
      )}

      {items.length > 0 && (
        <>
          <ul className="mt-3 divide-y divide-border border-t border-border" data-testid="opp-alert-list">
            {items.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{a.name} {a.hits > 0 && <Tag tone="teal"><span className="num">{a.hits}</span> {L("فرصة", "matches")}</Tag>}</p>
                  <p className="truncate text-xs text-muted-foreground">{describe(a)}</p>
                </div>
                <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`${L("حذف التنبيه", "Delete alert")} ${a.name}`} disabled={remove.isPending} onClick={() => remove.mutate({ id: a.id })}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
          <label className="mt-2 flex items-center justify-between gap-3 border-t border-border pt-3 text-sm">
            <span><span className="font-medium">{L("أعلمني بتنبيهاتي فقط", "Notify me only for my alerts")}</span><span className="block text-xs text-muted-foreground">{L("توقف إشعارات الفرص الأخرى، وتبقى كلها في القائمة أدناه.", "Other opportunity notices stop; they all stay in the list below.")}</span></span>
            <Switch checked={Boolean(q.data?.alertsOnly)} disabled={only.isPending} onCheckedChange={(v) => only.mutate({ on: v })} aria-label={L("أعلمني بتنبيهاتي فقط", "Notify me only for my alerts")} data-testid="opp-alert-only" />
          </label>
        </>
      )}
      {q.error && <Note tone="warn" className="mt-3">{errMsg(q.error)}</Note>}
    </section>
  );
}
