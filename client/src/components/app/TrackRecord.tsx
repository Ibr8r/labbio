import { CheckCircle2, Clock, Scale } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { TRACK_MIN_SAMPLES, type ProviderTrack } from "@shared/providerTrack";

/** The provider's record on finished LabiBid projects. No identity: only rates and counts. */
export function TrackRecord({ track, className }: { track: ProviderTrack | null | undefined; className?: string }) {
  const { L } = useI18n();
  if (!track) return null;
  if (track.completionPct == null && track.onTimePct == null && !track.disputesLost) {
    return <span data-testid="track-record" data-state="new" className={cn("text-xs text-muted-foreground", className)} title={L(`تظهر النسب بعد ${TRACK_MIN_SAMPLES} مشاريع منتهية على لبيبد`, `Rates show after ${TRACK_MIN_SAMPLES} finished LabiBid projects`)}>
      {track.completed ? L(`أنهى ${track.completed} مشروع على لبيبد`, `${track.completed} project${track.completed === 1 ? "" : "s"} completed on LabiBid`) : L("لا مشاريع منتهية على لبيبد بعد", "No finished LabiBid projects yet")}
    </span>;
  }
  return <span data-testid="track-record" data-state="rated" className={cn("inline-flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground", className)}>
    {track.completionPct != null && <span className="inline-flex items-center gap-1" title={L(`أنهى ${track.completed} من ${track.closed} مشروعاً انتهت على لبيبد (المتبقي أُلغي أو دخل نزاعاً)`, `Completed ${track.completed} of ${track.closed} closed LabiBid projects (the rest were cancelled or disputed)`)}>
      <CheckCircle2 className="size-3.5 text-teal" aria-hidden />{L(`أنجز ${track.completionPct}٪ من مشاريعه`, `${track.completionPct}% of projects completed`)}
    </span>}
    {track.onTimePct != null && <span className="inline-flex items-center gap-1" title={L(`سُلّم في موعده أو قبله: ${track.onTimeSamples} مشروعاً محسوباً`, `Delivered by the planned end date, over ${track.onTimeSamples} projects`)}>
      <Clock className="size-3.5" aria-hidden />{L(`في الموعد ${track.onTimePct}٪`, `${track.onTimePct}% on time`)}
    </span>}
    {track.disputesLost > 0 && <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-300" title={L("نزاعات حُسمت لصالح المشتري", "Disputes decided for the buyer")}>
      <Scale className="size-3.5" aria-hidden />{L(`${track.disputesLost} نزاع حُسم ضده`, `${track.disputesLost} dispute${track.disputesLost === 1 ? "" : "s"} lost`)}
    </span>}
  </span>;
}

/** One line for comparison tables. */
export function trackText(track: ProviderTrack | null | undefined, L: (a: string, e: string) => string): string {
  if (!track) return "—";
  const parts: string[] = [];
  if (track.completionPct != null) parts.push(L(`إنجاز ${track.completionPct}٪`, `${track.completionPct}% completed`));
  if (track.onTimePct != null) parts.push(L(`في الموعد ${track.onTimePct}٪`, `${track.onTimePct}% on time`));
  if (track.disputesLost) parts.push(L(`${track.disputesLost} نزاع خاسر`, `${track.disputesLost} disputes lost`));
  return parts.length ? parts.join(" · ") : L("لا بيانات كافية بعد", "Not enough data yet");
}
