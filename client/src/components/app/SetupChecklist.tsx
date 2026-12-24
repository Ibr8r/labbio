import { useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, ArrowRight, Check, CircleDashed, ListChecks } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Note, Num, Section } from "@/components/app/ui";

type L = (ar: string, en: string) => string;

/** Title and one-line hint for each checklist key the server sends. */
function itemText(key: string, L: L): { title: string; hint: string } {
  const m: Record<string, { title: string; hint: string }> = {
    "provider.about": { title: L("نبذة عن نشاطك", "About your business"), hint: L("عنوان قصير ونبذة يظهران للمشتري بعد الترسية.", "A short headline and bio buyers see after award.") },
    "provider.licence": { title: L("رقم الرخصة التجارية", "Trade licence number"), hint: L("مطلوب لمراجعة التوثيق.", "Needed for the verification review.") },
    "provider.specialties": { title: L("تخصصاتك", "Your specialties"), hint: L("الخدمات التي تقدمها؛ عليها تُبنى المطابقة مع الطلبات.", "The services you offer; matching with requests is built on them.") },
    "provider.areas": { title: L("مناطق الخدمة", "Service areas"), hint: L("الإمارات التي تعمل فيها.", "The emirates you work in.") },
    "provider.documents": { title: L("رفع الرخصة والمستندات", "Upload licence and documents"), hint: L("الرخصة التجارية والهوية لمراجعة فريق المنصة.", "Trade licence and ID for the platform team to review.") },
    "provider.verified": { title: L("اعتماد التوثيق", "Verification approved"), hint: L("بعد الاعتماد تصلك الفرص المطابقة ويمكنك تقديم العروض.", "Once approved you receive matching opportunities and can quote.") },
    "provider.firstQuote": { title: L("قدّم أول عرض", "Submit your first offer"), hint: L("اختر فرصة مطابقة وقدّم عرضاً واضحاً.", "Pick a matching opportunity and submit a clear offer.") },
    "org.details": { title: L("الرخصة والإمارة", "Licence and emirate"), hint: L("رقم الرخصة التجارية وإمارة المقر.", "Trade licence number and home emirate.") },
    "org.contact": { title: L("مسؤول التواصل", "Contact person"), hint: L("اسم المسؤول وهاتف أو بريد للتواصل.", "A contact name with a phone or email.") },
    "org.about": { title: L("نبذة عن الشركة", "About the company"), hint: L("تعريف قصير بالعربية أو الإنجليزية.", "A short introduction in Arabic or English.") },
    "provider.image": { title: L("أضف شعارك", "Add your logo"), hint: L("يظهر للعميل بعد الترسية وفي صفحتك العامة.", "Shown to the client after award and on your public page.") },
    "org.logo": { title: L("أضف شعار الشركة", "Add the company logo"), hint: L("يظهر في حساب الشركة وللطرف الآخر بعد الترسية.", "Shown in the company account and to the other party after award.") },
    "org.documents": { title: L("رفع الرخصة والمستندات", "Upload licence and documents"), hint: L("الرخصة التجارية للمراجعة.", "The trade licence for review.") },
    "org.verified": { title: L("اعتماد التوثيق", "Verification approved"), hint: L("يرفع حدود النشر ويُظهر شارة الشركة الموثقة.", "Lifts publishing limits and shows the verified badge.") },
    "org.team": { title: L("دعوة فريقك", "Invite your team"), hint: L("أضف زملاء بأدوار محددة.", "Add colleagues with specific roles.") },
    "org.approvals": { title: L("سياسة الموافقات", "Approval policy"), hint: L("من يوافق على الطلبات قبل نشرها.", "Who approves requests before they are published.") },
    "org.firstRequest": { title: L("أول طلب باسم الشركة", "First company request"), hint: L("اطلب ما تحتاجه ودع المزودين يتنافسون.", "Ask for what you need and let providers compete.") },
    "supplier.profile": { title: L("ملف المنافسة", "Competition profile"), hint: L("اربط ملف النشاط بالمنشأة لتقديم العروض باسمها.", "Link your business profile to quote for this business.") },
    "supplier.verified": { title: L("اعتماد التوثيق", "Verification approved"), hint: L("بعد الاعتماد تظهر لك طلبات الشراء المطابقة ويمكنك تقديم العروض.", "Once approved you see matching purchase requests and can quote.") },
    "supplier.products": { title: L("أضف منتجاتك", "Add your products"), hint: L("منتج نشط واحد على الأقل بسعره.", "At least one active product with its price.") },
    "supplier.stock": { title: L("سجّل المخزون", "Record your stock"), hint: L("كميات متوفرة في مستودعاتك.", "Quantities available in your warehouses.") },
  };
  return m[key] ?? { title: key, hint: "" };
}

/**
 * "Complete your account" for the provider, company and merchant dashboards: progress from the real
 * data, the next step first, and an alert when verification or a document needs attention.
 * Hidden once every required step is done and nothing needs attention.
 */
export function SetupChecklist({ workspace, orgId, slim = false }: { workspace: "provider" | "company" | "supplier"; orgId?: string; slim?: boolean }) {
  const { L, locale } = useI18n();
  const q = trpc.me.setupChecklist.useQuery({ workspace, orgId }, { enabled: workspace === "provider" || Boolean(orgId), staleTime: 30_000 });
  const [all, setAll] = useState(false);
  const c = q.data;
  if (!c) return null;
  const open = c.items.filter((i) => !i.done);
  const openRequired = open.filter((i) => !i.optional);
  const done = c.items.filter((i) => i.done);
  const SHOWN = 3;
  const visible = all ? open : open.slice(0, SHOWN);
  const alertText = (a: (typeof c.alerts)[number]) => {
    const date = a.date ? fmtDate(a.date, locale) : "";
    switch (a.kind) {
      case "expired": return { title: L("انتهى التوثيق", "Verification expired"), body: L(`انتهى في ${date}. جدّد المستندات لتعود الفرص والعروض.`, `It expired on ${date}. Renew your documents to get opportunities and offers back.`) };
      case "expiring": return { title: L("التوثيق ينتهي قريباً", "Verification ends soon"), body: L(`ينتهي في ${date}. ارفع المستندات المحدّثة قبل ذلك حتى لا يتوقف حسابك.`, `It ends on ${date}. Upload updated documents before then so your account is not paused.`) };
      case "doc_expired": return { title: L("مستند منتهي", "A document has expired"), body: L(`انتهى أحد مستنداتك في ${date}. ارفع نسخة سارية.`, `One of your documents expired on ${date}. Upload a valid copy.`) };
      case "doc_expiring": return { title: L("مستند ينتهي قريباً", "A document expires soon"), body: L(`أحد مستنداتك ينتهي في ${date}.`, `One of your documents expires on ${date}.`) };
      case "needs_information": return { title: L("المراجعة تحتاج معلومات", "The review needs information"), body: a.note || L("راجع ملاحظة فريق المنصة وأكمل المطلوب.", "Read the platform team's note and complete what is asked.") };
      case "rejected": return { title: L("رُفض التوثيق", "Verification rejected"), body: a.note || L("راجع السبب وأعد التقديم.", "See the reason and apply again.") };
      case "suspended": return { title: L("الحساب موقوف", "Account suspended"), body: a.note || L("تواصل مع الدعم.", "Contact support.") };
      case "pending": return { title: L("التوثيق قيد المراجعة", "Verification under review"), body: L("يراجع فريق المنصة مستنداتك يدوياً، وستصلك النتيجة بإشعار.", "The platform team reviews your documents by hand; you will be notified of the result.") };
    }
  };
  // on the dashboard: one slim line, and only alerts that ask for an action (verification under review shows in Settings)
  const alerts = slim ? c.alerts.filter((a) => a.kind !== "pending") : c.alerts;
  if (!openRequired.length && !alerts.length) return null;
  if (slim) {
    const nextItem = openRequired[0];
    return (
      <div className="space-y-3" data-testid="setup-checklist">
        {alerts.map((a) => {
          const t = alertText(a);
          return (
            <Note key={a.kind} tone="warn" icon={<AlertTriangle className="size-4" aria-hidden />} title={t.title}>
              <span data-testid={`setup-alert-${a.kind}`}>{t.body}</span>{" "}
              <Button asChild variant="outline" size="sm" className="ms-1 mt-1"><Link href={a.href}>{L("فتح التوثيق", "Open verification")}</Link></Button>
            </Note>
          );
        })}
        {nextItem && (
          <div className="surface flex flex-col gap-3 p-4 sm:flex-row sm:items-center" data-testid="setup-slim">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <ListChecks className="size-5 shrink-0 text-teal" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{L("أكمل حسابك", "Complete your account")} · <span data-testid="setup-progress"><Num>{c.done}</Num> {L("من", "of")} <Num>{c.total}</Num></span></p>
                <Progress value={c.percent} className="mt-1.5 h-1.5" aria-label={L("نسبة الاكتمال", "Completion")} />
              </div>
            </div>
            {c.canEdit && <Button asChild size="sm" variant="outline" className="self-start sm:self-auto"><Link href={nextItem.href} data-testid={`setup-item-${nextItem.key}`}>{L("التالي:", "Next:")} {itemText(nextItem.key, L).title}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="space-y-3" data-testid="setup-checklist">
      {c.alerts.map((a) => {
        const t = alertText(a);
        const tone = a.kind === "pending" ? "info" : "warn";
        return (
          <Note key={a.kind} tone={tone} icon={tone === "warn" ? <AlertTriangle className="size-4" aria-hidden /> : undefined} title={t.title}>
            <span data-testid={`setup-alert-${a.kind}`}>{t.body}</span>{" "}
            {a.kind !== "pending" && <Button asChild variant="outline" size="sm" className="ms-1 mt-1"><Link href={a.href}>{L("فتح التوثيق", "Open verification")}</Link></Button>}
          </Note>
        );
      })}
      {openRequired.length > 0 && (
        <Section
          title={<span className="inline-flex items-center gap-2"><ListChecks className="size-5 text-teal" aria-hidden />{L("أكمل حسابك", "Complete your account")}</span>}
          description={c.canEdit ? L("خطوات قليلة تفصلك عن استخدام الحساب بالكامل.", "A few steps between you and a fully working account.") : L("يكمل هذه الخطوات مالك الحساب أو مديره.", "The account owner or manager completes these steps.")}
        >
          <div className="mb-4 flex items-center gap-3">
            <Progress value={c.percent} className="h-2.5 flex-1" aria-label={L("نسبة الاكتمال", "Completion")} />
            <span className="shrink-0 text-sm font-semibold" data-testid="setup-progress"><Num>{c.done}</Num> {L("من", "of")} <Num>{c.total}</Num></span>
          </div>
          <ul className="grid gap-2 md:grid-cols-2">
            {visible.map((i, idx) => {
              const t = itemText(i.key, L);
              const next = idx === 0;
              return (
                <li key={i.key}>
                  <Link href={i.href} data-testid={`setup-item-${i.key}`} className={`group flex items-start gap-3 rounded-lg border p-3 transition-colors hover:border-teal/60 hover:bg-muted/40 ${next ? "border-teal bg-teal/5" : "border-border"}`}>
                    <CircleDashed className={`mt-0.5 size-5 shrink-0 ${next ? "text-teal" : "text-muted-foreground"}`} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2 text-sm font-semibold group-hover:text-teal">
                        {t.title}
                        {next && <span className="rounded-full bg-teal px-2 py-0.5 text-[11px] font-semibold text-white">{L("الخطوة التالية", "Next step")}</span>}
                        {i.optional && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{L("اختياري", "Optional")}</span>}
                      </span>
                      <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{t.hint}</span>
                    </span>
                    <ArrowRight className="mt-0.5 size-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
          {open.length > SHOWN && (
            <Button variant="ghost" size="sm" className="mt-2 text-teal" onClick={() => setAll((v) => !v)} aria-expanded={all} data-testid="setup-toggle">
              {all ? L("عرض أقل", "Show less") : <>{L("عرض كل الخطوات", "Show all steps")} (<Num>{open.length}</Num>)</>}
            </Button>
          )}
          {done.length > 0 && (
            <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="font-medium">{L("تم:", "Done:")}</span>
              {done.map((i) => <span key={i.key} className="inline-flex items-center gap-1"><Check className="size-3.5 text-teal" aria-hidden />{itemText(i.key, L).title}</span>)}
            </p>
          )}
        </Section>
      )}
    </div>
  );
}
