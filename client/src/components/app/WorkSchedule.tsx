import { useEffect, useState } from "react";
import { toast } from "sonner";
import { CalendarOff, Clock, Plus, Trash2 } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Section } from "@/components/app/ui";
import { dayName, parseSchedule, uaeParts, type DayOff, type WorkDay } from "@shared/workSchedule";

const ORDER = [6, 0, 1, 2, 3, 4, 5];
const DEFAULT_DAYS: Record<number, WorkDay | null> = Object.fromEntries(ORDER.map((d) => [d, d === 5 ? null : { day: d, open: "08:00", close: "18:00" }]));

/**
 * «ساعات العمل والإجازات»: the provider's working days and hours and days off, in UAE time.
 * Days off mute new matched opportunities like «busy»; urgent requests reach only providers working at that
 * moment; buyers see the hours, and a day off running now, on offers.
 */
export function WorkScheduleCard() {
  const { L, t, locale } = useI18n();
  const utils = trpc.useUtils();
  const profile = trpc.provider.profile.useQuery(undefined, { staleTime: 30_000 });
  const stored = parseSchedule((profile.data as { workSchedule?: unknown } | null | undefined)?.workSchedule);
  const [days, setDays] = useState<Record<number, WorkDay | null>>(DEFAULT_DAYS);
  const [stated, setStated] = useState(false);
  const [off, setOff] = useState<DayOff[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  useEffect(() => {
    if (!profile.data) return;
    setStated(Boolean(stored?.week.length));
    if (stored?.week.length) setDays(Object.fromEntries(ORDER.map((d) => [d, stored.week.find((w) => w.day === d) ?? null])));
    setOff(stored?.off ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.data]);
  const save = trpc.provider.setWorkSchedule.useMutation({
    onSuccess: () => { void utils.provider.profile.invalidate(); toast.success(L("حُفظت ساعات العمل والإجازات", "Working hours and days off saved")); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  if (!profile.data) return null;
  const today = uaeParts().ymd;
  const week = stated ? ORDER.map((d) => days[d]).filter((w): w is WorkDay => Boolean(w)) : [];
  const submit = (nextOff = off) => save.mutate({ schedule: week.length || nextOff.length ? { week, off: nextOff } : null });
  const addOff = () => {
    if (!from) return;
    const next = [...off, { from, to: to || from, ...(note.trim() ? { note: note.trim() } : {}) }].sort((a, b) => a.from.localeCompare(b.from));
    setOff(next); setFrom(""); setTo(""); setNote("");
    submit(next);
  };
  return (
    <Section title={L("ساعات العمل والإجازات", "Working hours and days off")} description={L("بتوقيت الإمارات. في أيام الإجازة لا تصلك فرص مطابقة جديدة، والطلبات العاجلة تصل فقط لمن يعمل في وقتها. يرى العميل ساعاتك على عرضك.", "UAE time. On days off no new matched opportunities reach you, and urgent requests go only to providers working at that moment. Clients see your hours on your offer.")} className="mt-5">
      <div data-testid="work-schedule" className="grid gap-6 lg:grid-cols-2">
        <div>
          <label className="flex items-center gap-2 text-sm font-medium">
            <input type="checkbox" checked={stated} onChange={(e) => setStated(e.target.checked)} data-testid="hours-stated" />
            <Clock className="size-4" aria-hidden />{L("أحدد أيام وساعات عملي", "I state my working days and hours")}
          </label>
          {!stated && <p className="mt-2 text-xs text-muted-foreground">{L("بدون ساعات محددة تُعامل متاحاً في كل الأوقات.", "Without stated hours you are treated as available at all times.")}</p>}
          {stated && (
            <ul className="mt-3 space-y-2">
              {ORDER.map((d) => {
                const w = days[d];
                return (
                  <li key={d} className="flex flex-wrap items-center gap-2 text-sm">
                    <label className="flex w-28 items-center gap-2">
                      <input type="checkbox" checked={Boolean(w)} onChange={(e) => setDays((cur) => ({ ...cur, [d]: e.target.checked ? { day: d, open: "08:00", close: "18:00" } : null }))} data-testid={`day-${d}`} />
                      {dayName(d, locale)}
                    </label>
                    {w ? (
                      <>
                        <input type="time" value={w.open} aria-label={L(`بداية ${dayName(d, locale)}`, `${dayName(d, locale)} start`)} onChange={(e) => setDays((cur) => ({ ...cur, [d]: { ...w, open: e.target.value } }))} className="h-9 rounded-lg border border-input bg-background px-2" dir="ltr" />
                        <span className="text-muted-foreground">–</span>
                        <input type="time" value={w.close} aria-label={L(`نهاية ${dayName(d, locale)}`, `${dayName(d, locale)} end`)} onChange={(e) => setDays((cur) => ({ ...cur, [d]: { ...w, close: e.target.value } }))} className="h-9 rounded-lg border border-input bg-background px-2" dir="ltr" />
                      </>
                    ) : <span className="text-xs text-muted-foreground">{L("عطلة", "Closed")}</span>}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted-foreground">{L("وقت نهاية قبل البداية يعني أن الدوام يمتد بعد منتصف الليل.", "An end time before the start means the shift runs past midnight.")}</p>
          <Button className="mt-3" size="sm" disabled={save.isPending} onClick={() => submit()} data-testid="hours-save">{L("حفظ الساعات", "Save hours")}</Button>
        </div>
        <div>
          <p className="flex items-center gap-2 text-sm font-medium"><CalendarOff className="size-4" aria-hidden />{L("أيام الإجازة", "Days off")}</p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="text-xs text-muted-foreground">{L("من", "From")}<input type="date" min={today} value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 block h-9 rounded-lg border border-input bg-background px-2 text-sm text-foreground" data-testid="off-from" /></label>
            <label className="text-xs text-muted-foreground">{L("إلى", "To")}<input type="date" min={from || today} value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 block h-9 rounded-lg border border-input bg-background px-2 text-sm text-foreground" data-testid="off-to" /></label>
            <Input className="h-9 w-40" value={note} maxLength={80} onChange={(e) => setNote(e.target.value)} placeholder={L("ملاحظة (اختياري)", "Note (optional)")} aria-label={L("ملاحظة", "Note")} />
            <Button size="sm" variant="outline" className="h-9" disabled={!from || save.isPending} onClick={addOff} data-testid="off-add"><Plus className="size-4" aria-hidden />{L("إضافة", "Add")}</Button>
          </div>
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
            {off.length === 0 && <li className="p-3 text-sm text-muted-foreground">{L("لا توجد إجازات قادمة.", "No upcoming days off.")}</li>}
            {off.map((o, i) => (
              <li key={`${o.from}-${i}`} className="flex items-center justify-between gap-2 p-3 text-sm">
                <span>{o.from === o.to ? fmtDate(o.from, locale) : `${fmtDate(o.from, locale)} – ${fmtDate(o.to, locale)}`}{o.note ? <span className="text-muted-foreground"> · {o.note}</span> : null}{o.from <= today && today <= o.to ? <strong className="ms-2 text-amber-700 dark:text-amber-300">{L("الآن", "Now")}</strong> : null}</span>
                <Button size="icon" variant="ghost" aria-label={L("حذف الإجازة", "Remove day off")} disabled={save.isPending} onClick={() => { const next = off.filter((_, j) => j !== i); setOff(next); submit(next); }}><Trash2 className="size-4" /></Button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Section>
  );
}
