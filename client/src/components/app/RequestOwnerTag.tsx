import { Building2, User } from "lucide-react";
import { useI18n } from "@/i18n";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

/** Whose request this is: «شركة · name» for a company request, «شخصي» for a personal one. */
export function RequestOwnerTag({ orgId, className }: { orgId: string | null | undefined; className?: string }) {
  const { L, locale } = useI18n();
  const me = useMe();
  if (!orgId) return <span data-testid="owner-tag" data-kind="personal" className={cn("inline-flex items-center gap-1 rounded-full border border-teal/30 bg-teal/5 px-2 py-0.5 text-[11px] font-medium text-teal", className)}><User className="size-3" aria-hidden />{L("شخصي", "Personal")}</span>;
  const m = me.data?.memberships.find((x) => x.orgId === orgId);
  const name = m ? (locale === "ar" ? m.nameAr : m.nameEn) || m.name : "";
  return <span data-testid="owner-tag" data-kind="company" className={cn("inline-flex max-w-full items-center gap-1 rounded-full bg-navy px-2 py-0.5 text-[11px] font-medium text-white dark:bg-teal/25 dark:text-foreground", className)}><Building2 className="size-3 shrink-0" aria-hidden /><span className="truncate">{L("شركة", "Company")}{name ? ` · ${name}` : ""}</span></span>;
}
