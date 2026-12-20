import { Link, useLocation, useSearch } from "wouter";
import { Building2, ShieldCheck, Store, Tags, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";

type Workspace = "provider" | "supplier" | "company";
type Tab = { to: string; ar: string; en: string; icon: LucideIcon };

/**
 * The one place for an account's profile and settings: every workspace shows the same tabs in the
 * same order (company profile → public profile → specialties & coverage → verification), so a setting
 * lives in exactly one page instead of being repeated across profile, company and verification pages.
 */
export const SETTINGS_TABS: Record<Workspace, Tab[]> = {
  provider: [
    { to: "/provider/profile", ar: "الملف التعريفي", en: "Public profile", icon: Store },
    { to: "/provider/specialties", ar: "التخصصات والتغطية", en: "Specialties & coverage", icon: Tags },
    { to: "/provider/verification", ar: "التوثيق", en: "Verification", icon: ShieldCheck },
  ],
  supplier: [
    { to: "/supplier/company", ar: "ملف المنشأة", en: "Company profile", icon: Building2 },
    { to: "/supplier/profile", ar: "الملف التعريفي", en: "Public profile", icon: Store },
    { to: "/supplier/specialties", ar: "التخصصات والتغطية", en: "Specialties & coverage", icon: Tags },
    { to: "/supplier/verification", ar: "التوثيق", en: "Verification", icon: ShieldCheck },
  ],
  company: [
    { to: "/company/settings", ar: "ملف المنشأة", en: "Company profile", icon: Building2 },
    { to: "/company/verification", ar: "التوثيق", en: "Verification", icon: ShieldCheck },
  ],
};

export const settingsPaths = (w: Workspace) => SETTINGS_TABS[w].map((t) => t.to);

export function workspaceOf(path: string): Workspace {
  return path.startsWith("/supplier") ? "supplier" : path.startsWith("/company") ? "company" : "provider";
}

export function SettingsTabs({ className = "" }: { className?: string }) {
  const { L } = useI18n();
  const [loc] = useLocation();
  const search = useSearch();
  const org = new URLSearchParams(search).get("org");
  const tabs = SETTINGS_TABS[workspaceOf(loc)];
  return (
    <nav aria-label={L("الملف والإعدادات", "Profile & settings")} className={`-mx-1 mb-5 overflow-x-auto ${className}`}>
      <ul className="flex min-w-max gap-1 border-b border-border px-1">
        {tabs.map((t) => {
          const active = loc === t.to;
          const Icon = t.icon;
          return (
            <li key={t.to}>
              <Link
                href={org ? `${t.to}?org=${encodeURIComponent(org)}` : t.to}
                aria-current={active ? "page" : undefined}
                className={`-mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm font-medium transition-colors ${active ? "border-teal text-navy dark:text-white" : "border-transparent text-muted-foreground hover:text-foreground"}`}
              >
                <Icon className="size-4" aria-hidden />
                {L(t.ar, t.en)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
