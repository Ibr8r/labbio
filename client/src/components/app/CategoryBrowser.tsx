import { useState } from "react";
import { ChevronLeft, ChevronRight, HelpCircle, Search, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { errMsg } from "@/lib/format";
import { useDebounced } from "@/pages/buyer/_shared";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Spinner } from "@/components/app/ui";
import { CatIcon } from "@/components/app/CatIcon";

type Crumb = { id: string; nameAr: string; nameEn: string };
export type PickedCategory = { id: string; nameAr: string; nameEn: string; path: string; level: number; breadcrumb: Crumb[] };
type Step = { kind: "groups" } | { kind: "group"; id: string } | { kind: "children"; parent: Crumb; trail: Crumb[] };

/**
 * Choosing a category step by step: 12 display groups → sections (with icons) → subcategories → specialties, with
 * instant search in Arabic and English (synonyms included) and «Didn't find it?», which suggests a category from a
 * description and keeps it for staff review. Names always show in the person's language.
 * `selected` + `multi` turn it into a checklist (provider and merchant specialties).
 */
export function CategoryBrowser({ onPick, selected, multi = false, minLevel = 2, autoFocus = false, className, hideSearch = false, excludeRegulated = false }: {
  onPick: (c: PickedCategory) => void;
  selected?: Set<string>;
  multi?: boolean;
  /** the shallowest level that can be picked (2: a subcategory or a specialty) */
  minLevel?: number;
  autoFocus?: boolean;
  className?: string;
  /** the page has its own search box */
  hideSearch?: boolean;
  /** hide regulated sections (requests there wait for a licensing review) */
  excludeRegulated?: boolean;
}) {
  const { L, bi, locale } = useI18n();
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim(), 200);
  const [step, setStep] = useState<Step>({ kind: "groups" });
  const groups = trpc.catalog.groups.useQuery(undefined, { staleTime: 300_000 });
  const parentId = step.kind === "children" ? step.parent.id : "";
  const kids = trpc.catalog.children.useQuery({ parentId }, { enabled: Boolean(parentId), staleTime: 300_000 });
  const res = trpc.catalog.search.useQuery({ q: dq, limit: 12 }, { enabled: dq.length >= 2, staleTime: 60_000 });
  const Chevron = locale === "ar" ? ChevronLeft : ChevronRight;
  const searching = dq.length >= 2;

  const pick = (c: { id: string; nameAr: string; nameEn: string; path: string; level: number }, breadcrumb: Crumb[]) => onPick({ id: c.id, nameAr: c.nameAr, nameEn: c.nameEn, path: c.path, level: c.level, breadcrumb });
  const isOn = (id: string) => Boolean(selected?.has(id));
  const shown = (groups.data ?? []).map((g) => ({ ...g, sections: excludeRegulated ? g.sections.filter((c) => !c.isRegulated) : g.sections })).filter((g) => g.sections.length);
  const group = step.kind === "group" ? shown.find((g) => g.id === step.id) : undefined;

  const back = () => {
    if (step.kind === "group") setStep({ kind: "groups" });
    else if (step.kind === "children") {
      if (step.trail.length > 1) setStep({ kind: "children", parent: step.trail[step.trail.length - 2], trail: step.trail.slice(0, -1) });
      else {
        const g = groups.data?.find((x) => x.sections.some((s) => s.id === step.parent.id));
        setStep(g ? { kind: "group", id: g.id } : { kind: "groups" });
      }
    }
  };

  return (
    <div className={cn("rounded-xl border border-border bg-muted/30 p-3", className)}>
      {!hideSearch && <label className="relative block">
        <span className="sr-only">{L("ابحث في التصنيفات", "Search categories")}</span>
        <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("ابحث بالعربية أو الإنجليزية: سقالات، تكييف، laptop…", "Search in Arabic or English: scaffolding, AC, لابتوب…")} className="h-11 bg-card ps-9" autoFocus={autoFocus} maxLength={80} />
      </label>}

      {searching ? (
        <div className="mt-2" aria-live="polite">
          {res.isFetching && <p className="text-xs text-muted-foreground"><Spinner /> {L("جارٍ البحث…", "Searching…")}</p>}
          {res.data && !res.data.filter((c) => c.level >= minLevel).length && <p className="text-xs text-muted-foreground">{L("لا نتائج. جرّب كلمة أخرى أو صف ما تحتاجه أدناه.", "No results. Try another word or describe your need below.")}</p>}
          <ul className="space-y-1">
            {res.data?.filter((c) => c.level >= minLevel).map((c) => (
              <li key={c.id}>
                <button type="button" aria-pressed={multi ? isOn(c.id) : undefined} onClick={() => pick(c, c.breadcrumb.map((b) => ({ id: b.id, nameAr: b.nameAr, nameEn: b.nameEn })))} className={cn("w-full rounded-lg px-3 py-2 text-start text-sm hover:bg-accent", isOn(c.id) && "bg-teal/10")}>
                  <span className="font-medium text-foreground">{bi(c)}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{c.breadcrumb.slice(0, -1).map((b) => bi(b)).join(" › ")}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className={hideSearch ? "" : "mt-3"}>
          {step.kind !== "groups" && (
            <div className="mb-2 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
              <button type="button" className="rounded px-1.5 py-1 font-medium text-teal-700 hover:bg-accent dark:text-teal-300" onClick={back}>{L("رجوع", "Back")}</button>
              <span aria-hidden>·</span>
              <button type="button" className="rounded px-1.5 py-1 hover:bg-accent" onClick={() => setStep({ kind: "groups" })}>{L("كل المجموعات", "All groups")}</button>
              {step.kind === "group" && group && <><Chevron className="size-3" aria-hidden /><span className="font-medium text-foreground">{bi(group)}</span></>}
              {step.kind === "children" && step.trail.map((t, i) => (
                <span key={t.id} className="inline-flex items-center gap-1"><Chevron className="size-3" aria-hidden />
                  {i < step.trail.length - 1 ? <button type="button" className="rounded px-1 hover:bg-accent" onClick={() => setStep({ kind: "children", parent: t, trail: step.trail.slice(0, i + 1) })}>{bi(t)}</button> : <span className="font-medium text-foreground">{bi(t)}</span>}
                </span>
              ))}
            </div>
          )}

          {step.kind === "groups" && (groups.isLoading ? <Spinner /> : (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-2">
              {shown.map((g) => (
                <li key={g.id}>
                  <button type="button" onClick={() => setStep({ kind: "group", id: g.id })} className="flex h-full w-full items-center gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-start text-sm hover:border-teal/60 hover:bg-accent">
                    <CatIcon name={g.icon} className="size-5 shrink-0 text-teal" />
                    <span className="min-w-0 font-medium leading-snug">{bi(g)}</span>
                  </button>
                </li>
              ))}
            </ul>
          ))}

          {step.kind === "group" && group && (
            <ul className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-2">
              {group.sections.map((c) => (
                <li key={c.id}>
                  <button type="button" onClick={() => setStep({ kind: "children", parent: c, trail: [c] })} className="flex w-full items-center gap-2 rounded-lg border border-border bg-card px-3 py-2.5 text-start text-sm hover:border-teal/60 hover:bg-accent">
                    <CatIcon name={c.icon} className="size-5 shrink-0 text-teal" />
                    <span className="min-w-0 flex-1 font-medium">{bi(c)}</span>
                    {c.isRegulated && <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">{L("منظّم", "Regulated")}</span>}
                    <Chevron className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {step.kind === "children" && (kids.isLoading ? <Spinner /> : (
            <ul className="space-y-1">
              {step.trail.length >= minLevel && (
                <li>
                  <button type="button" aria-pressed={multi ? isOn(step.parent.id) : undefined} onClick={() => { const c = kids.data?.[0]; pick({ id: step.parent.id, nameAr: step.parent.nameAr, nameEn: step.parent.nameEn, path: c ? c.path.replace(/[./][^./]+$/, "") : "", level: step.trail.length }, step.trail); }} className={cn("w-full rounded-lg border border-dashed border-teal/50 px-3 py-2 text-start text-sm hover:bg-accent", isOn(step.parent.id) && "bg-teal/10")}>
                    <span className="font-medium">{L("كل ما في", "All of")} {bi(step.parent)}</span>
                  </button>
                </li>
              )}
              {kids.data?.filter((c) => !excludeRegulated || !c.isRegulated).map((c) => {
                const canPick = c.level >= minLevel;
                const drill = c.childCount > 0;
                return (
                  <li key={c.id} className="flex items-stretch gap-1">
                    <button type="button" aria-pressed={multi && canPick ? isOn(c.id) : undefined} onClick={() => (drill ? setStep({ kind: "children", parent: c, trail: [...step.trail, c] }) : canPick ? pick(c, c.breadcrumb) : undefined)} className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-lg bg-card px-3 py-2 text-start text-sm hover:bg-accent", isOn(c.id) && "bg-teal/10")}>
                      <span className="min-w-0 flex-1">{bi(c)}</span>
                      {drill && <Chevron className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                    </button>
                  </li>
                );
              })}
            </ul>
          ))}
        </div>
      )}

      <NotFound onPick={onPick} />
    </div>
  );
}

/** «Didn't find it?»: describe the need; the platform suggests categories and keeps the description for staff. */
function NotFound({ onPick }: { onPick: (c: PickedCategory) => void }) {
  const { L, bi, locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const m = trpc.catalog.suggest.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  if (!open) return (
    <button type="button" onClick={() => setOpen(true)} className="mt-2 inline-flex min-h-8 items-center gap-1.5 text-sm font-medium text-teal-700 hover:underline dark:text-teal-300">
      <HelpCircle className="size-4" aria-hidden />{L("لم تجد ما تبحث عنه؟", "Didn't find what you're looking for?")}
    </button>
  );
  return (
    <div className="mt-3 space-y-2 rounded-lg border border-border bg-card p-3">
      <p className="text-sm font-medium">{L("صف ما تحتاجه بجملة، ونقترح لك التصنيف الأقرب.", "Describe what you need in a sentence and we suggest the closest category.")}</p>
      <Textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} dir="auto" className="min-h-20" placeholder={L("مثال: أحتاج تركيب مظلات سيارات في فيلا", "e.g. I need car-park shades installed at a villa")} aria-label={L("وصف الحاجة", "Describe your need")} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" type="button" disabled={m.isPending || text.trim().length < 5} onClick={() => m.mutate({ text: text.trim(), locale })}>{m.isPending ? <Spinner /> : <Sparkles className="size-4" aria-hidden />}{L("اقترح تصنيفاً", "Suggest a category")}</Button>
        <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>{L("إغلاق", "Close")}</Button>
      </div>
      {m.data && (
        <div className="space-y-1">
          {m.data.candidates.length ? (
            <>
              <p className="text-xs text-muted-foreground">{L("أقرب التصنيفات لوصفك:", "Closest categories to your description:")}</p>
              <ul className="space-y-1">
                {m.data.candidates.map((c) => (
                  <li key={c.id}>
                    <button type="button" onClick={() => onPick({ id: c.id, nameAr: c.nameAr, nameEn: c.nameEn, path: c.path, level: c.level, breadcrumb: c.breadcrumb.map((b) => ({ id: b.id, nameAr: b.nameAr, nameEn: b.nameEn })) })} className="w-full rounded-lg px-3 py-2 text-start text-sm hover:bg-accent">
                      <span className="font-medium">{bi(c)}</span>
                      <span className="block truncate text-[11px] text-muted-foreground">{c.breadcrumb.slice(0, -1).map((b) => bi(b)).join(" › ")}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          ) : <p className="text-xs text-muted-foreground">{L("لم نجد تصنيفاً قريباً.", "We found no close category.")}</p>}
          <p className="text-xs text-muted-foreground">{L("أرسلنا وصفك لفريق المنصة لمراجعته وإضافة تخصص جديد إن لزم.", "We sent your description to the platform team to review and add a new specialty if needed.")}</p>
        </div>
      )}
    </div>
  );
}
