import { useState } from "react";
import { Link } from "wouter";
import { Megaphone, Wrench, X } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";

export function AnnouncementBanner() {
  const { locale, t } = useI18n();
  // refreshed every minute so a maintenance window shows up on pages that are already open
  const info = trpc.catalog.publicInfo.useQuery(undefined, { staleTime: 60_000, refetchInterval: 60_000, refetchOnWindowFocus: false });
  const ann = info.data?.announcement ?? null;
  const ro = info.data?.readOnly ?? null;
  const dismissKey = ann ? `labbio-ann-dismissed:${ann.updatedAt ?? ann.messageEn.slice(0, 24)}` : "";
  const [dismissedKey, setDismissedKey] = useState<string>(() => {
    try {
      return sessionStorage.getItem("labbio-ann-dismissed") ?? "";
    } catch {
      return "";
    }
  });

  // maintenance mode cannot be dismissed: until it ends, nothing people try to save will go through
  if (ro) {
    return (
      <div role="status" data-testid="read-only-banner" className="border-b border-amber-500/40 bg-amber-100 px-4 py-2.5 text-xs text-amber-950 sm:text-sm dark:bg-amber-950/60 dark:text-amber-50">
        <div className="mx-auto flex max-w-[1400px] items-center gap-2">
          <Wrench className="size-4 shrink-0" aria-hidden />
          <p className="min-w-0 font-medium leading-snug">{locale === "ar" ? ro.messageAr : ro.messageEn}</p>
        </div>
      </div>
    );
  }
  if (!ann || !ann.enabled || dismissedKey === dismissKey) return null;
  const text = locale === "ar" ? ann.messageAr : ann.messageEn;
  if (!text?.trim()) return null;
  const linkLabel = locale === "ar" ? ann.linkLabelAr || t("a.learnMore") : ann.linkLabelEn || t("a.learnMore");

  const toneClass =
    ann.tone === "warn"
      ? "bg-amber-500/15 text-amber-950 border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-100"
      : ann.tone === "info"
        ? "bg-navy text-white border-white/10 dark:bg-slate-800"
        : "bg-teal text-white border-teal/40";

  return (
    <div role="status" className={cn("border-b px-4 py-2 text-xs sm:text-sm", toneClass)}>
      <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Megaphone className="size-4 shrink-0" aria-hidden />
          <p className="min-w-0 leading-snug">
            <span>{text}</span>
            {ann.link && (
              <Link href={ann.link} className="ms-2 font-semibold underline underline-offset-4 hover:opacity-85">
                {linkLabel}
              </Link>
            )}
          </p>
        </div>
        <button
          type="button"
          aria-label={t("a.close")}
          className="shrink-0 rounded p-1 opacity-80 hover:opacity-100"
          onClick={() => {
            setDismissedKey(dismissKey);
            try {
              sessionStorage.setItem("labbio-ann-dismissed", dismissKey);
            } catch {
              /* ignore */
            }
          }}
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
