import { Eye, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { getViewAs, stopViewAs } from "@/lib/viewAs";

/** Shown on every page while a platform admin views the platform as one user (read only). */
export function ViewAsBanner() {
  const { L } = useI18n();
  const v = getViewAs();
  if (!v) return null;
  return (
    <div role="status" className="sticky top-0 z-50 flex flex-wrap items-center justify-center gap-3 bg-[var(--st-warn-bg)] px-4 py-2 text-sm text-[var(--st-warn-fg)]" data-testid="view-as-banner">
      <Eye className="size-4" aria-hidden />
      <span>{L(`تعرض المنصة كما يراها: ${v.name ?? "—"}${v.accountNo ? ` (${v.accountNo})` : ""} — للقراءة فقط، ولا يُحفظ أي تغيير.`, `Viewing the platform as ${v.name ?? "—"}${v.accountNo ? ` (${v.accountNo})` : ""} — read only; nothing can be changed.`)}</span>
      <Button size="sm" variant="outline" className="h-7" onClick={stopViewAs} data-testid="view-as-exit"><X className="size-3.5" />{L("إنهاء العرض", "Stop viewing")}</Button>
    </div>
  );
}
