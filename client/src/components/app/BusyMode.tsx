import { useState } from "react";
import { CalendarClock, Coffee, Siren } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";

const isBusy = (until: Date | string | null | undefined) => Boolean(until && new Date(until).getTime() > Date.now());
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * «Busy» for a provider or merchant: no new matched opportunities until a date, so a full order book does not
 * turn into missed opportunities and slower response figures. Offers, projects and direct invitations carry on.
 * `compact` is the one-line version for the opportunities page.
 */
export function BusyMode({ compact = false }: { compact?: boolean }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const profile = trpc.provider.profile.useQuery(undefined, { staleTime: 30_000 });
  const tomorrow = new Date(Date.now() + 86_400_000);
  const [date, setDate] = useState(ymd(new Date(Date.now() + 7 * 86_400_000)));
  const [open, setOpen] = useState(false);
  const set = trpc.provider.setBusy.useMutation({
    onSuccess: (r) => {
      void utils.provider.profile.invalidate();
      toast.success(r.busyUntil ? L("فعّلت وضع «مشغول»", "Busy mode is on") : L("رجعت تستقبل الفرص الجديدة", "You are receiving new opportunities again"));
      setOpen(false);
    },
    onError: (e) => toast.error(e.message),
  });
  const p = profile.data;
  if (!p) return null;
  const until = (p as { busyUntil?: Date | string | null }).busyUntil;
  const busy = isBusy(until);
  // end of the chosen day, local time
  const submit = () => { const [y, m, d] = date.split("-").map(Number); set.mutate({ until: new Date(y, m - 1, d, 23, 59, 0).toISOString() }); };

  if (busy) {
    return (
      <div className="flex flex-col gap-3 rounded-xl border border-[var(--st-warn-dot)]/40 bg-[var(--st-warn-bg)] p-4 text-[var(--st-warn-fg)] sm:flex-row sm:items-center" data-testid="busy-on" role="status">
        <Coffee className="size-5 shrink-0" aria-hidden />
        <p className="min-w-0 flex-1 text-sm">
          <strong>{L("أنت في وضع «مشغول»", "You are in busy mode")}</strong> {L("حتى", "until")} <strong>{fmtDate(until!, locale)}</strong>.{" "}
          {L("لا تصلك فرص مطابقة جديدة، وتبقى عروضك ومشاريعك والدعوات المباشرة كما هي.", "No new matched opportunities reach you; your offers, projects and direct invitations carry on.")}
        </p>
        <Button size="sm" variant="outline" className="self-start bg-card sm:self-auto" disabled={set.isPending} onClick={() => set.mutate({ until: null })} data-testid="busy-end">{L("إنهاء الآن", "End now")}</Button>
      </div>
    );
  }
  if (compact) return null;
  return (
    <section className="surface p-4" data-testid="busy-off">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <CalendarClock className="hidden size-5 shrink-0 text-muted-foreground sm:block" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">{L("عندك شغل كتير؟", "Fully booked?")}</p>
          <p className="text-xs text-muted-foreground">{L("فعّل «مشغول» لتتوقف الفرص الجديدة مؤقتاً، بدون ما تتأثر سرعة استجابتك.", "Turn on busy mode to pause new opportunities without hurting your response figures.")}</p>
        </div>
        {!open && <Button size="sm" variant="outline" className="self-start sm:self-auto" onClick={() => setOpen(true)} data-testid="busy-open">{L("وضع «مشغول»", "Busy mode")}</Button>}
      </div>
      {open && (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-border pt-3">
          <label className="text-sm">
            <span className="mb-1 block text-xs text-muted-foreground">{L("مشغول حتى نهاية يوم", "Busy until the end of")}</span>
            <input type="date" value={date} min={ymd(tomorrow)} max={ymd(new Date(Date.now() + 89 * 86_400_000))} onChange={(e) => setDate(e.target.value)} className="h-10 rounded-lg border border-input bg-background px-3 text-sm" data-testid="busy-date" />
          </label>
          <Button size="sm" className="h-10" disabled={!date || set.isPending} onClick={submit} data-testid="busy-save">{L("تفعيل", "Turn on")}</Button>
          <Button size="sm" variant="ghost" className="h-10" onClick={() => setOpen(false)}>{L("إلغاء", "Cancel")}</Button>
        </div>
      )}
    </section>
  );
}

/** Urgent requests (2–6 hour offers) reach available providers at once; a provider who cannot come fast turns them off. */
export function EmergencyAlerts() {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const profile = trpc.provider.profile.useQuery(undefined, { staleTime: 30_000 });
  const set = trpc.provider.setEmergencyAlerts.useMutation({
    onSuccess: (_r, v) => { void utils.provider.profile.invalidate(); toast.success(v.on ? L("ستصلك الطلبات العاجلة فوراً", "Urgent requests will reach you at once") : L("لن تصلك الطلبات العاجلة", "Urgent requests will not reach you")); },
    onError: (e) => toast.error(e.message),
  });
  const p = profile.data;
  if (!p || p.businessType === "supplier") return null;
  const on = p.emergencyAlerts !== false;
  return <div className="surface flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-testid="emergency-alerts">
    <div className="min-w-0"><p className="flex items-center gap-1.5 text-sm font-semibold"><Siren className="size-4 text-red-600" aria-hidden />{L("الطلبات العاجلة (طوارئ)", "Urgent requests (emergency)")}</p>
      <p className="text-xs text-muted-foreground">{on ? L("تصلك فوراً الطلبات العاجلة في إماراتك، والعروض عليها تُغلق خلال 2 إلى 6 ساعات.", "Urgent requests in your emirates reach you at once; their offers close within 2 to 6 hours.") : L("متوقفة: لا تصلك الطلبات العاجلة.", "Off: urgent requests do not reach you.")}</p></div>
    <Button size="sm" variant={on ? "outline" : "default"} disabled={set.isPending} onClick={() => set.mutate({ on: !on })} data-testid="emergency-toggle">{on ? L("إيقاف", "Turn off") : L("تفعيل", "Turn on")}</Button>
  </div>;
}
