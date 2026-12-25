import { useMemo, useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  BellRing, Building2, Gift, Camera, Laptop, Network, Phone, Search, ShieldCheck, Store, Tags, UserCog, UserPlus, Users, type LucideIcon,
} from "lucide-react";
import { useI18n } from "@/i18n";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/lib/me";

type Tab = { to: string; ar: string; en: string; icon?: LucideIcon; hintAr?: string; hintEn?: string };

/**
 * The one place for settings. "This account" holds what belongs to the account in use (the company,
 * the provider or the merchant: profile, verification, branches, staff); "my settings" holds what
 * belongs to the person in every account (mobile number, notifications, devices, data). Every page
 * keeps its own address, so older links still open the same page, now inside this frame.
 */
export const SETTINGS: Record<Exclude<Workspace, "admin">, Tab[]> = {
  // the personal account photo; company, merchant and provider accounts set their logo in their own profile
  buyer: [{ to: "/account/photo", ar: "اسمك وصورتك", en: "Your name and photo", icon: Camera, hintAr: "لحسابك الشخصي فقط", hintEn: "Your personal account only" }],
  provider: [
    { to: "/provider/profile", ar: "الملف التعريفي", en: "Public profile", icon: Store, hintAr: "ما يراه العملاء عنك", hintEn: "What clients see about you" },
    { to: "/provider/specialties", ar: "التخصصات والتغطية", en: "Specialties & coverage", icon: Tags, hintAr: "ما تقدّمه وأين", hintEn: "What you offer and where" },
    { to: "/provider/verification", ar: "التوثيق", en: "Verification", icon: ShieldCheck, hintAr: "الحالة والوثائق والتجديد", hintEn: "Status, documents, renewal" },
  ],
  supplier: [
    { to: "/supplier/company", ar: "ملف المنشأة", en: "Company profile", icon: Building2, hintAr: "الاسم والشعار والتواصل", hintEn: "Name, logo, contact" },
    { to: "/supplier/profile", ar: "الملف التعريفي", en: "Public profile", icon: Store, hintAr: "ما يراه المشترون عنك", hintEn: "What buyers see about you" },
    { to: "/supplier/specialties", ar: "التخصصات والتغطية", en: "Specialties & coverage", icon: Tags, hintAr: "ما تبيعه وأين", hintEn: "What you sell and where" },
    { to: "/supplier/verification", ar: "التوثيق", en: "Verification", icon: ShieldCheck, hintAr: "الحالة والوثائق والتجديد", hintEn: "Status, documents, renewal" },
    { to: "/supplier/staff", ar: "الموظفون", en: "Staff", icon: Users, hintAr: "من يدير المتجر معك", hintEn: "Who runs the store with you" },
    { to: "/supplier/branches", ar: "الفروع", en: "Branches", icon: Network, hintAr: "مواقع البيع والتسليم", hintEn: "Selling and delivery sites" },
  ],
  company: [
    { to: "/company/settings", ar: "ملف المنشأة", en: "Company profile", icon: Building2, hintAr: "الاسم والشعار والتواصل", hintEn: "Name, logo, contact" },
    { to: "/company/verification", ar: "التوثيق والرخصة", en: "Verification & licence", icon: ShieldCheck, hintAr: "الحالة والوثائق والتجديد", hintEn: "Status, documents, renewal" },
    { to: "/company/branches", ar: "الفروع ومراكز التكلفة", en: "Branches & cost centres", icon: Network, hintAr: "والميزانيات السنوية", hintEn: "And yearly budgets" },
  ],
};

/** The person's own settings, the same in every account. */
export const MY_SETTINGS: Tab[] = [
  { to: "/account/phone", ar: "رقم الموبايل", en: "Mobile number", icon: Phone, hintAr: "للدخول والتنبيهات", hintEn: "For sign-in and alerts" },
  { to: "/account/notifications", ar: "الإشعارات", en: "Notifications", icon: BellRing, hintAr: "ماذا يصلك بالبريد", hintEn: "What reaches you by email" },
  { to: "/account/devices", ar: "الأجهزة المسجّلة", en: "Signed-in devices", icon: Laptop, hintAr: "أين أنت مسجّل الدخول", hintEn: "Where you are signed in" },
  { to: "/account/privacy", ar: "بياناتي وحذف الحساب", en: "My data & deletion", icon: UserCog, hintAr: "تنزيل نسخة أو طلب حذف", hintEn: "Download a copy or ask to delete" },
  { to: "/account/types", ar: "حساباتي", en: "My accounts", icon: UserPlus, hintAr: "إضافة حساب جديد", hintEn: "Add a new account" },
  { to: "/account/invite", ar: "ادعُ غيرك", en: "Invite others", icon: Gift, hintAr: "رابطك ومن انضم عبره", hintEn: "Your link and who joined" },
];

type Ws = Exclude<Workspace, "admin">;
const isWs = (w: string | null): w is Ws => w === "buyer" || w === "provider" || w === "company" || w === "supplier";

/** /account pages carry the account they were opened from, so the frame keeps showing that account. */
export function accountHref(to: string, ws: Workspace) {
  return ws === "buyer" || ws === "admin" ? to : `${to}?ws=${ws}`;
}
/** The account an /account page belongs to (from ?ws=), else the personal account. */
export function accountPageWs(search: string): Ws {
  const w = new URLSearchParams(search).get("ws");
  return isWs(w) ? w : "buyer";
}

/** Where the "Settings" item of each account opens. */
export function settingsHome(ws: Workspace) {
  if (ws === "admin") return "/admin/settings";
  return SETTINGS[ws][0]?.to ?? MY_SETTINGS[0].to;
}
export function settingsPaths(ws: Workspace) {
  return ws === "admin" ? [] : [...SETTINGS[ws].map((t) => t.to), ...MY_SETTINGS.map((t) => t.to)];
}
export function isSettingsPath(ws: Workspace, path: string) {
  return settingsPaths(ws).includes(path);
}

/**
 * Pages that share one menu item: each list page shows the others as tabs above it,
 * so the menu stays short and nothing becomes harder to reach.
 */
const HUBS: Record<Ws, Tab[][]> = {
  buyer: [
    [{ to: "/app/contracts", ar: "العقود", en: "Contracts" }, { to: "/app/invoices", ar: "الفواتير", en: "Invoices" }],
    [{ to: "/app/support", ar: "الدعم", en: "Support" }, { to: "/app/disputes", ar: "النزاعات", en: "Disputes" }],
  ],
  provider: [
    [{ to: "/provider/opportunities", ar: "الفرص", en: "Opportunities" }, { to: "/provider/auctions", ar: "المزادات", en: "Auctions" }],
    [{ to: "/provider/contracts", ar: "العقود", en: "Contracts" }, { to: "/provider/invoices", ar: "الفواتير", en: "Invoices" }],
    [{ to: "/provider/support", ar: "الدعم", en: "Support" }, { to: "/provider/disputes", ar: "النزاعات", en: "Disputes" }],
  ],
  company: [
    [{ to: "/company/approvals", ar: "الموافقات", en: "Approvals" }, { to: "/company/members", ar: "الأعضاء", en: "Members" }],
    [{ to: "/company/contracts", ar: "العقود وأوامر الشراء", en: "Contracts & LPOs" }, { to: "/company/invoices", ar: "الفواتير", en: "Invoices" }, { to: "/company/reports", ar: "تقرير الإنفاق", en: "Spend report" }],
    [{ to: "/company/support", ar: "الدعم", en: "Support" }, { to: "/company/disputes", ar: "النزاعات", en: "Disputes" }],
  ],
  supplier: [
    [{ to: "/supplier/opportunities", ar: "الفرص", en: "Opportunities" }, { to: "/supplier/auctions", ar: "المزادات", en: "Auctions" }],
    [{ to: "/supplier/quotes", ar: "عروضي", en: "My quotes" }, { to: "/supplier/projects", ar: "المشاريع", en: "Projects" }],
    [{ to: "/supplier/catalog", ar: "المنتجات", en: "Products" }, { to: "/supplier/inventory", ar: "المخزون", en: "Inventory" }, { to: "/supplier/reports", ar: "التقارير", en: "Reports" }],
    [{ to: "/supplier/orders", ar: "الطلبات", en: "Orders" }, { to: "/supplier/returns", ar: "المرتجعات", en: "Returns" }],
    [{ to: "/supplier/contracts", ar: "العقود", en: "Contracts" }, { to: "/supplier/invoices", ar: "الفواتير", en: "Invoices" }],
    [{ to: "/supplier/support", ar: "الدعم", en: "Support" }, { to: "/supplier/disputes", ar: "النزاعات", en: "Disputes" }],
  ],
};
/** The other pages that a menu item stands for (its hub), so the item stays marked on all of them. */
export function hubOf(ws: Workspace, to: string): string[] {
  if (ws === "admin") return [];
  return HUBS[ws].find((h) => h[0].to === to)?.slice(1).map((t) => t.to) ?? [];
}

const tabCls = (active: boolean) =>
  cn("-mb-px flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition-colors",
    active ? "border-[var(--acc)] text-foreground" : "border-transparent text-muted-foreground hover:text-foreground");

/** Tabs above a list page that shares its menu item with others. */
export function SectionTabs({ ws, path }: { ws: Workspace; path: string }) {
  const { L } = useI18n();
  if (ws === "admin") return null;
  const hub = HUBS[ws].find((h) => h.some((t) => t.to === path));
  if (!hub) return null;
  return (
    <nav aria-label={L("أقسام هذه الصفحة", "Sections")} className="-mx-1 mb-5 overflow-x-auto" data-testid="section-tabs">
      <ul className="flex min-w-max gap-1 border-b border-border px-1">
        {hub.map((t) => (
          <li key={t.to}>
            <Link href={t.to} aria-current={t.to === path ? "page" : undefined} className={tabCls(t.to === path)}>{L(t.ar, t.en)}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function SettingsLink({ t, href, active }: { t: Tab; href: string; active: boolean }) {
  const { L } = useI18n();
  const Icon = t.icon;
  return (
    <Link href={href} aria-current={active ? "page" : undefined}
      className={cn("flex items-start gap-3 rounded-lg px-3 py-2 transition-colors", active ? "bg-accent text-accent-foreground" : "hover:bg-muted")}>
      {Icon && <Icon className={cn("mt-0.5 size-4.5 shrink-0", active ? "text-teal" : "text-muted-foreground")} aria-hidden />}
      <span className="min-w-0">
        <span className={cn("block text-sm", active ? "font-semibold" : "font-medium")}>{L(t.ar, t.en)}</span>
        {t.hintAr && <span className="hidden text-xs text-muted-foreground lg:block">{L(t.hintAr, t.hintEn ?? t.hintAr)}</span>}
      </span>
    </Link>
  );
}

/**
 * The settings frame: a list of every setting on the side (on phones, a row above the page)
 * and the page itself beside it. Shown around any settings page, of any account.
 */
export function SettingsFrame({ ws, path, accountTitle, children }: { ws: Workspace; path: string; accountTitle?: string; children: ReactNode }) {
  const { L } = useI18n();
  const [q, setQ] = useState("");
  const own = ws === "admin" ? [] : SETTINGS[ws];
  const match = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (t: Tab) => !s || [t.ar, t.en, t.hintAr ?? "", t.hintEn ?? ""].some((x) => x.toLowerCase().includes(s));
  }, [q]);
  const groups: { title: string; tabs: Tab[]; href: (t: Tab) => string }[] = [
    ...(own.length ? [{ title: accountTitle ? L(`هذا الحساب · ${accountTitle}`, `This account · ${accountTitle}`) : L("هذا الحساب", "This account"), tabs: own, href: (t: Tab) => t.to }] : []),
    { title: L("إعداداتي · لكل حساباتي", "My settings · all my accounts"), tabs: MY_SETTINGS, href: (t: Tab) => accountHref(t.to, ws) },
  ];
  const all = groups.flatMap((g) => g.tabs.map((t) => ({ t, href: g.href(t) })));
  return (
    <div data-testid="settings-frame">
      <div className="mb-4">
        <h1 className="text-2xl font-bold">{L("الإعدادات", "Settings")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{L("كل إعداد في مكان واحد: ما يخص هذا الحساب، ثم ما يخصك أنت في كل حساباتك.", "Every setting in one place: this account's first, then yours across all your accounts.")}</p>
      </div>
      {/* phones: one scrolling row of every setting */}
      <nav aria-label={L("أقسام الإعدادات", "Settings sections")} className="-mx-1 mb-5 overflow-x-auto lg:hidden">
        <ul className="flex min-w-max gap-1 px-1">
          {all.map(({ t, href }) => (
            <li key={t.to}>
              <Link href={href} aria-current={t.to === path ? "page" : undefined}
                className={cn("flex min-h-10 items-center whitespace-nowrap rounded-full border px-3.5 text-sm", t.to === path ? "border-transparent bg-accent font-semibold text-accent-foreground" : "border-border bg-card text-foreground/80")}>
                {L(t.ar, t.en)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <div className="lg:grid lg:grid-cols-[17rem_minmax(0,1fr)] lg:items-start lg:gap-6">
        <nav aria-label={L("أقسام الإعدادات", "Settings sections")} className="surface sticky top-20 hidden p-2 lg:block">
          <label className="mb-1 flex items-center gap-2 rounded-lg border border-border bg-background px-2.5">
            <Search className="size-4 text-muted-foreground" aria-hidden />
            <span className="sr-only">{L("ابحث في الإعدادات", "Search settings")}</span>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("ابحث في الإعدادات…", "Search settings…")} className="h-9 w-full min-w-0 bg-transparent text-sm outline-none" />
          </label>
          {groups.map((g) => {
            const tabs = g.tabs.filter(match);
            if (!tabs.length) return null;
            return (
              <div key={g.title}>
                <p className="px-3 pb-1 pt-3 text-[11px] font-semibold text-muted-foreground">{g.title}</p>
                {tabs.map((t) => <SettingsLink key={t.to} t={t} href={g.href(t)} active={t.to === path} />)}
              </div>
            );
          })}
          {!all.some(({ t }) => match(t)) && <p className="px-3 py-4 text-sm text-muted-foreground">{L("لا يوجد إعداد بهذا الاسم.", "No setting by that name.")}</p>}
        </nav>
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
