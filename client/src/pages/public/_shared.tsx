import { Fragment, type ReactNode } from "react";
import { Link } from "wouter";
import type { inferRouterOutputs } from "@trpc/server";
import { ArrowUpRight, ChevronLeft, Search, ShieldCheck } from "lucide-react";
import type { AppRouter } from "../../../../server/routers";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { CatIcon } from "@/components/app/CatIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DataTable, type Column } from "@/components/app/DataTable";
import { EmptyState, ErrorState, Note, Num, Spinner, Tag } from "@/components/app/ui";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";

export type RouterOutputs = inferRouterOutputs<AppRouter>;
export type CategoryNode = {
  id: string;
  parentId: string | null;
  level: number;
  path: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  icon: string | null;
  isActive: boolean;
  isRegulated: boolean;
  requiresLicense: boolean;
  sortOrder: number;
  canonicalId?: string | null;
  children: CategoryNode[];
};
export type CategoryDetail = NonNullable<RouterOutputs["catalog"]["get"]>;
export type CategoryField = CategoryDetail["fields"][number];
export type FaqEntry = RouterOutputs["cms"]["faq"][number];
export type IntegrationInfo = RouterOutputs["catalog"]["publicInfo"]["integrations"];
export type Step = { title: string; description: string };
type LinkVariant = "default" | "outline" | "secondary" | "ghost" | "link" | "destructive";
type LinkSize = "default" | "sm" | "lg";

/** Only a same-origin pathname is accepted as a continuation target. */
export function safeNext(value: string | null | undefined, fallback = "/app"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u0020]/.test(value)) return fallback;
  try {
    const url = new URL(value, window.location.origin);
    return url.origin === window.location.origin ? `${url.pathname}${url.search}${url.hash}` : fallback;
  } catch {
    return fallback;
  }
}

export function SessionLink({ next, children, className, variant = "default", size = "default" }: {
  next: string;
  children: ReactNode;
  className?: string;
  variant?: LinkVariant;
  size?: LinkSize;
}) {
  const { t } = useI18n();
  const me = trpc.auth.me.useQuery(undefined, { retry: false });
  if (me.isError) return <ErrorState error={me.error} onRetry={() => void me.refetch()} className={className} />;
  if (me.isLoading || me.data === undefined) {
    return <Button variant={variant} size={size} className={className} disabled aria-busy="true" title={t("a.loading")}><Spinner /> {children}</Button>;
  }
  const href = me.data ? safeNext(next) : `/login?next=${encodeURIComponent(safeNext(next))}`;
  return <Button asChild variant={variant} size={size} className={className}><Link href={href}>{children}</Link></Button>;
}

export function RequestCta({ categoryId, className, disabledReason }: { categoryId?: string; className?: string; disabledReason?: string }) {
  const { t } = useI18n();
  const next = categoryId ? `/app/requests/new?cat=${encodeURIComponent(categoryId)}` : "/app/requests/new";
  if (disabledReason) {
    return (
      <div className={cn("space-y-2", className)}>
        <Button disabled className="w-full sm:w-auto" title={disabledReason}>{t("nav.postRequest")}</Button>
        <p className="max-w-xl text-sm leading-relaxed text-muted-foreground">{disabledReason}</p>
      </div>
    );
  }
  return <SessionLink next={next} size="lg" className={cn("w-full sm:w-auto", className)}><ArrowUpRight className="size-4 rtl:rotate-180" aria-hidden />{t("nav.postRequest")}</SessionLink>;
}

export function CtaLink({ href, children, variant = "outline", className }: { href: string; children: ReactNode; variant?: LinkVariant; className?: string }) {
  return <Button asChild variant={variant} size="lg" className={cn("w-full sm:w-auto", className)}><Link href={href}>{children}<ArrowUpRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>;
}

export function TextLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return <Link href={href} className={cn("inline-flex items-center gap-1.5 text-sm font-semibold text-teal hover:text-teal-600 dark:text-teal-300 dark:hover:text-teal-100", className)}>{children}<ArrowUpRight className="size-3.5 rtl:rotate-180" aria-hidden /></Link>;
}

export function Heading({ title, description, action, eyebrow }: { title: ReactNode; description?: ReactNode; action?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-7 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-3xl">
        {eyebrow && <p className="kicker mb-2 text-teal">{eyebrow}</p>}
        <h2 className="text-2xl font-bold text-foreground sm:text-3xl">{title}</h2>
        {description && <p className="mt-2 text-base leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function CategoryCrumbs({ items, currentId }: { items: CategoryNode[]; currentId?: string }) {
  const { t, bi } = useI18n();
  return (
    <nav aria-label={t("nav.categories")} className="mb-6 flex flex-wrap items-center gap-1.5 text-xs sm:text-sm">
      <Link href="/" className="text-muted-foreground hover:text-teal">{t("nav.home")}</Link>
      <ChevronLeft className="size-3.5 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
      <Link href="/categories" className="text-muted-foreground hover:text-teal">{t("nav.categories")}</Link>
      {items.map((item) => (
        <Fragment key={item.id}>
          <ChevronLeft className="size-3.5 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
          {item.id === currentId ? <span aria-current="page" className="max-w-full text-foreground">{bi(item)}</span> : <Link href={`/categories/${item.slug}`} className="text-muted-foreground hover:text-teal">{bi(item)}</Link>}
        </Fragment>
      ))}
    </nav>
  );
}

export function categoryServiceCount(node: CategoryNode): number {
  if (node.level === 3) return 1;
  return (node.children ?? []).reduce((sum, child) => sum + categoryServiceCount(child), 0);
}

export function ServiceCount({ count }: { count: number }) {
  const { L } = useI18n();
  return <span className="inline-flex items-baseline gap-1 text-xs text-muted-foreground"><Num>{count}</Num> {L("خدمة", count === 1 ? "service" : "services")}</span>;
}

export function CategoryGrid({ categories, className }: { categories: CategoryNode[]; className?: string }) {
  const { bi, L } = useI18n();
  if (!categories.length) return <EmptyState title={L("لا توجد تصنيفات منشورة حالياً", "No published categories right now")} />;
  return (
    <ul className={cn("grid gap-3 sm:grid-cols-2 lg:grid-cols-3", className)}>
      {categories.map((category) => (
        <li key={category.id}>
          <Link href={`/categories/${category.slug}`} className="group surface flex h-full items-center gap-3 p-4 transition-colors hover:border-teal/50 hover:bg-accent/30">
            <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-navy/5 text-teal dark:bg-white/5"><CatIcon name={category.icon} className="size-5" /></span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-foreground group-hover:text-teal">{bi(category)}</span><span className="mt-1 block"><ServiceCount count={categoryServiceCount(category)} /></span></span>
            <ArrowUpRight className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-teal rtl:rotate-180" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function CategorySearch({ value, onChange, onSubmit, compact = false }: { value: string; onChange: (value: string) => void; onSubmit: () => void; compact?: boolean }) {
  const { t, L } = useI18n();
  return (
    <form role="search" className="w-full" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <label htmlFor="public-category-search" className="mb-2 block text-sm font-medium text-foreground">{L("ابحث عن خدمة أو تصنيف", "Find a service or category")}</label>
      <div className={cn("flex flex-col gap-2 sm:flex-row", compact && "sm:flex-row")}>
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute inset-y-0 start-3 my-auto size-4 text-muted-foreground" aria-hidden />
          <Input id="public-category-search" type="search" value={value} onChange={(event) => onChange(event.target.value)} maxLength={80} placeholder={L("مثل: تنظيف، تكييف، برمجة…", "Try cleaning, air conditioning, software…")} className="h-11 bg-card ps-9 pe-3" />
        </div>
        <Button type="submit" className="h-11">{t("a.search")}<Search className="size-4" aria-hidden /></Button>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{L("حرفان على الأقل للبحث في الاسم والمرادفات.", "Enter at least two characters to search names and synonyms.")}</p>
    </form>
  );
}

export function ProcessSteps({ steps, numbered = true }: { steps: Step[]; numbered?: boolean }) {
  return (
    <ol className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {steps.map((step, index) => (
        <li key={step.title} className="surface flex gap-3 p-5">
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-teal ring-1 ring-teal/15"><Num className="text-xs font-bold">{numbered ? index + 1 : "—"}</Num></span>
          <div><h3 className="text-base font-semibold text-foreground">{step.title}</h3><p className="mt-2 text-sm leading-relaxed text-muted-foreground">{step.description}</p></div>
        </li>
      ))}
    </ol>
  );
}

export function IntegrationStatusGrid({ integrations }: { integrations: IntegrationInfo }) {
  const { L, t } = useI18n();
  const items = [
    { label: L("البريد الإلكتروني", "Email notifications"), enabled: integrations.emailNotifications },
    { label: L("رسائل SMS وواتساب", "SMS & WhatsApp"), enabled: integrations.smsWhatsApp },
    { label: L("الإشعارات الفورية", "Push notifications"), enabled: integrations.pushNotifications },
    { label: L("الدفع الإلكتروني", "Online payments"), enabled: integrations.paymentsOnline },
    { label: L("المساعد الذكي", "AI assistant"), enabled: integrations.aiAssistant },
    { label: L("التحقق الثنائي", "Two-factor authentication"), enabled: integrations.twoFactor },
  ];
  return <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{items.map((item) => <li key={item.label} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2.5 text-sm"><span>{item.label}</span><Tag tone={item.enabled ? "teal" : "neutral"}>{item.enabled ? t("flags.on") : t("flags.off")}</Tag></li>)}</ul>;
}

export function PlatformIntegrations() {
  const { L, t } = useI18n();
  const info = trpc.catalog.publicInfo.useQuery(undefined, { staleTime: 30_000 });
  if (info.isLoading) return <div className="h-24 animate-pulse rounded-lg bg-muted" role="status" aria-label={t("a.loading")} />;
  if (info.isError) return <ErrorState error={info.error} onRetry={() => void info.refetch()} title={L("تعذر تحميل حالة التكاملات", "Could not load integration status")} />;
  if (!info.data) return null;
  return <IntegrationStatusGrid integrations={info.data.integrations} />;
}

export function HonestyPanel({ className }: { className?: string }) {
  const { L, t } = useI18n();
  return (
    <div className={cn("rounded-xl border border-border bg-sand/40 p-5 sm:p-6 dark:bg-white/[0.03]", className)}>
      <div className="mb-4 flex items-center gap-2"><ShieldCheck className="size-5 text-teal" aria-hidden /><h3 className="text-lg font-semibold text-foreground">{L("وضوح من البداية", "Clarity from the start")}</h3></div>
      <ul className="mb-5 space-y-2 text-sm leading-relaxed text-muted-foreground"><li>{t("flags.free")}</li><li>{t("m.noFunds")}</li><li>{t("m.noTaxInvoice")}</li><li>{t("legal.draft")}</li></ul>
      <p className="mb-3 text-xs font-semibold text-foreground">{L("حالة تكاملات المنصة", "Platform integration status")}</p>
      <PlatformIntegrations />
    </div>
  );
}

export function FaqAccordion({ entries, limit }: { entries: FaqEntry[]; limit?: number }) {
  const { L, locale } = useI18n();
  const items = entries.slice(0, limit);
  if (!items.length) return <EmptyState title={L("لا توجد أسئلة منشورة بعد", "No published questions yet")} />;
  return (
    <Accordion type="multiple" defaultValue={items[0] ? [items[0].id] : []} className="space-y-2">
      {items.map((entry) => (
        <AccordionItem key={entry.id} value={entry.id} className="rounded-lg border border-border bg-card px-4 sm:px-5">
          <AccordionTrigger className="text-start text-base font-semibold text-foreground hover:no-underline sm:text-lg">{locale === "ar" ? entry.questionAr : entry.questionEn}</AccordionTrigger>
          <AccordionContent className="pb-5 text-sm leading-relaxed text-muted-foreground sm:text-base"><SafeArticle body={locale === "ar" ? entry.answerAr : entry.answerEn} /></AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

function safeHttpUrl(value: string): boolean {
  try { const url = new URL(value); return url.protocol === "https:" || url.protocol === "http:"; } catch { return false; }
}

function inlineContent(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > cursor) nodes.push(text.slice(cursor, index));
    if (match[3] !== undefined) nodes.push(<strong key={`bold-${index}`}>{match[3]}</strong>);
    else if (match[2] && safeHttpUrl(match[2])) nodes.push(<a key={`link-${index}`} href={match[2]} target="_blank" rel="noopener noreferrer" className="font-medium text-teal underline decoration-teal/40 underline-offset-4 hover:text-teal-600 dark:text-teal-300">{match[1]}</a>);
    else nodes.push(match[0]);
    cursor = index + match[0].length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

/** A deliberately small Markdown subset. All text is rendered as React text, never HTML. */
export function SafeArticle({ body, className }: { body: string; className?: string }) {
  const blocks: ReactNode[] = [];
  let paragraph: string[] = [];
  let list: { ordered: boolean; text: string }[] = [];
  let blank = true;
  const flushParagraph = () => {
    if (paragraph.length) blocks.push(<p key={`p-${blocks.length}`}>{inlineContent(paragraph.join(" "))}</p>);
    paragraph = [];
  };
  const flushList = () => {
    if (!list.length) return;
    const Tag = list[0].ordered ? "ol" : "ul";
    blocks.push(<Tag key={`list-${blocks.length}`} className={cn("space-y-2 ps-5", list[0].ordered ? "list-decimal" : "list-disc")}>{list.map((item, index) => <li key={index} className="ps-1">{inlineContent(item.text)}</li>)}</Tag>);
    list = [];
  };
  const flush = () => { flushParagraph(); flushList(); };
  for (const rawLine of body.replace(/\r\n?/g, "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line) { flush(); blank = true; continue; }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    const bullet = line.match(/^[-*]\s+(.+)$/);
    const ordered = line.match(/^\d+[.)]\s+(.+)$/);
    if (heading) {
      flush();
      const level = heading[1].length;
      const Tag = level === 1 ? "h1" : level === 2 ? "h2" : "h3";
      blocks.push(<Tag key={`heading-${blocks.length}`} className={cn("font-bold text-foreground", level === 1 ? "text-2xl" : level === 2 ? "mt-2 text-xl" : "mt-2 text-lg")}>{inlineContent(heading[2])}</Tag>);
    } else if (bullet || ordered) {
      flushParagraph();
      const isOrdered = Boolean(ordered);
      if (list.length && list[0].ordered !== isOrdered) flushList();
      list.push({ ordered: isOrdered, text: bullet?.[1] ?? ordered?.[1] ?? line });
    } else {
      flushList();
      if (blank) flushParagraph();
      // Unsupported block syntax (including quotes) is kept as readable plain text.
      paragraph.push(line.replace(/^>\s?/, ""));
    }
    blank = false;
  }
  flush();
  return <div className={cn("space-y-4 leading-relaxed text-foreground", className)}>{blocks}</div>;
}

const FIELD_TYPE_KEYS: Record<string, readonly [string, string]> = {
  text: ["نص", "Text"], number: ["رقم", "Number"], unit: ["قيمة ووحدة", "Value & unit"], date: ["تاريخ", "Date"],
  select: ["اختيار واحد", "Single choice"], multiselect: ["اختيارات متعددة", "Multiple choices"], file: ["ملف مرفق", "File attachment"],
  location: ["موقع", "Location"], boolean: ["نعم / لا", "Yes / no"],
};

export function CategoryFields({ fields }: { fields: CategoryField[] }) {
  const { L, t, locale } = useI18n();
  const columns: Column<CategoryField>[] = [
    { key: "field", header: L("الحقل", "Field"), cell: (field) => <span className="font-medium">{locale === "ar" ? field.labelAr : field.labelEn}</span>, sortValue: (field) => locale === "ar" ? field.labelAr : field.labelEn, searchValue: (field) => `${field.labelAr} ${field.labelEn}`, csv: (field) => locale === "ar" ? field.labelAr : field.labelEn },
    { key: "type", header: L("نوع الإجابة", "Answer type"), cell: (field) => { const pair = FIELD_TYPE_KEYS[field.type] ?? [field.type, field.type]; return L(pair[0], pair[1]); }, sortValue: (field) => field.type, searchValue: (field) => `${field.type} ${L(...(FIELD_TYPE_KEYS[field.type] ?? [field.type, field.type]))}` },
    { key: "required", header: t("a.required"), cell: (field) => <Tag tone={field.required ? "teal" : "neutral"}>{field.required ? t("a.required") : t("a.optional")}</Tag>, sortValue: (field) => field.required ? 1 : 0, searchValue: (field) => `${field.required ? L("مطلوب", "Required") : L("اختياري", "Optional")}` },
  ];
  return <DataTable data={fields} columns={columns} rowKey={(field) => field.id} emptyTitle={L("لا توجد حقول إضافية لهذا التصنيف", "No additional fields for this category")} exportName="category-fields" initialPageSize={10} pageSizeOptions={[10, 25, 50]} />;
}

export function NotFoundView({ className }: { className?: string }) {
  const { t, L } = useI18n();
  return (
    <div className={cn("py-12 sm:py-20", className)}>
      <EmptyState icon={<Num className="text-2xl font-bold">404</Num>} title={t("e.notFoundTitle")} hint={L("قد يكون الرابط قديمًا أو المحتوى غير منشور. يمكنك العودة إلى الخدمات أو الصفحة الرئيسية.", "The link may be outdated or the content unpublished. Return to the services catalog or the home page.")} action={<div className="flex flex-wrap justify-center gap-2"><Button asChild><Link href="/">{t("nav.home")}</Link></Button><Button asChild variant="outline"><Link href="/categories">{t("nav.categories")}</Link></Button></div>} />
    </div>
  );
}
