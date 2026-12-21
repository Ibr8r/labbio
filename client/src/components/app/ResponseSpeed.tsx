import { Zap } from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import { formatWithin, responseTier } from "@shared/responseTime";

type Speed = { replyHours: number | null; offerHours: number | null };

/** «يرد عادة خلال ساعتين» from measured replies; «سريع الرد» when that is 2 hours or less. Nothing when not measured. */
export function ResponseSpeed({ speed, className }: { speed: Speed | null | undefined; className?: string }) {
  const { L, locale } = useI18n();
  if (!speed || (speed.replyHours == null && speed.offerHours == null)) return null;
  const lc = locale === "ar" ? "ar" : "en";
  const tier = responseTier(speed.replyHours);
  return <span data-testid="response-speed" data-tier={tier ?? "none"} className={cn("inline-flex flex-wrap items-center gap-x-2 gap-y-0.5", className)}>
    {tier === "fast" && <span className="inline-flex items-center gap-1 rounded-full bg-teal/10 px-1.5 py-0.5 font-medium text-teal-700 dark:text-teal-300"><Zap className="size-3" aria-hidden />{L("سريع الرد", "Quick to reply")}</span>}
    {speed.replyHours != null && <span title={L("الوسيط من ردوده على رسائل المشترين خلال آخر 90 يوماً", "Median of replies to buyer messages in the last 90 days")}>{L(`يرد عادة ${formatWithin(speed.replyHours, lc)}`, `Usually replies ${formatWithin(speed.replyHours, lc)}`)}</span>}
    {speed.replyHours == null && speed.offerHours != null && <span title={L("المتوسط من نشر الطلب حتى أول عرض يقدّمه", "Average from a request being posted to this provider's first offer")}>{L(`يقدّم عرضه عادة ${formatWithin(speed.offerHours, lc)}`, `Usually sends offers ${formatWithin(speed.offerHours, lc)}`)}</span>}
  </span>;
}

/** One line for comparison tables. */
export function responseText(speed: Speed | null | undefined, L: (a: string, e: string) => string, locale: string): string {
  const lc = locale === "ar" ? "ar" : "en";
  if (!speed) return "—";
  const parts: string[] = [];
  if (speed.replyHours != null) parts.push(L(`الرد ${formatWithin(speed.replyHours, lc)}`, `Replies ${formatWithin(speed.replyHours, lc)}`));
  if (speed.offerHours != null) parts.push(L(`العرض ${formatWithin(speed.offerHours, lc)}`, `Offers ${formatWithin(speed.offerHours, lc)}`));
  return parts.length ? parts.join(" · ") : L("لا بيانات كافية بعد", "Not enough data yet");
}
