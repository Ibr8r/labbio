import { Boxes, ClipboardList, PackageCheck, Receipt, RotateCcw, ShieldCheck, Tags, Truck, Undo2, Users, Warehouse } from "lucide-react";
import { Link } from "wouter";
import { useI18n } from "@/i18n";
import { Note, Tag } from "@/components/app/ui";
import { CtaLink, Heading, ProcessSteps, SessionLink, TextLink, type Step } from "./_shared";

/** Public introduction for merchants & suppliers. Describes only what the supplier workspace already does. */
export default function SupplierJoin() {
  const { t, L } = useI18n();
  const demand = [
    { icon: ClipboardList, title: L("طلبات توريد من المشترين", "Supply requests from buyers"), body: L("أفراد وشركات ينشرون طلبات شراء وتوريد وتأجير معدات، وتصلك المطابقة لتصنيفاتك ومناطقك.", "Individuals and companies post purchase, supply and equipment-rental requests, matched to your categories and areas.") },
    { icon: Truck, title: L("طلبات مواد من مقدمي الخدمات", "Material requests from service providers"), body: L("المقاولون ومقدمو الخدمات يطلبون مواد مشاريعهم من الموردين داخل المنصة، وهذه الطلبات تذهب للموردين فقط.", "Contractors and providers source materials for their projects on the platform; these requests go to suppliers only.") },
  ];
  const tools = [
    { icon: Tags, title: L("كتالوج وأسعار", "Catalog & pricing"), body: L("منتجاتك بالعلامة والباركود والضريبة، مع شرائح أسعار حسب الكمية.", "Products with brand, barcode and tax, plus quantity price tiers.") },
    { icon: Warehouse, title: L("مخازن ومخزون", "Warehouses & stock"), body: L("عدة مخازن، وسجل حركة لكل تغيير، ولا يُسمح بمخزون سالب.", "Several warehouses, a movement ledger for every change, and no negative stock.") },
    { icon: PackageCheck, title: L("أوامر وشحنات", "Orders & dispatch"), body: L("كل ترسية تصبح أمر بيع، مع شحن جزئي ومتابعة التسليم.", "Each award becomes a sales order, with partial dispatch and delivery tracking.") },
    { icon: Receipt, title: L("فواتير ومدفوعات", "Invoices & payments"), body: L("فواتير وإثبات دفع ضمن نفس مسار المشروع.", "Invoices and payment confirmation within the same project flow.") },
    { icon: Undo2, title: L("مرتجعات", "Returns"), body: L("طلب إرجاع، قرار، استلام وإعادة للمخزون بخطوات واضحة.", "Return request, decision, receipt and restocking in clear steps.") },
    { icon: Users, title: L("فريق وصلاحيات", "Team & permissions"), body: L("مبيعات ومخازن ومالية، لكل دور صلاحياته على الخادم.", "Sales, warehouse and finance staff, each with server-enforced permissions.") },
  ];
  const steps: Step[] = [
    { title: L("سجّل نشاطك كمورد", "Register as a supplier"), description: L("أنشئ حساب المورد والتاجر: الاسم التجاري والرخصة والتصنيفات ومناطق التوريد. يُنشأ مخزنك الرئيسي تلقائياً.", "Create your merchant & supplier account: trading name, license, categories and supply areas. Your main warehouse is created for you.") },
    { title: L("أضف منتجاتك ومخزونك", "Add products & stock"), description: L("ارفع الكتالوج وحدد الأسعار وشرائح الكمية وأرصدة المخازن.", "Load your catalog, set prices, quantity tiers and warehouse balances.") },
    { title: L("وثّق نشاطك", "Get verified"), description: L("ارفع الرخصة التجارية والهوية للمراجعة البشرية؛ لا تُقدَّم العروض قبل الاعتماد.", "Upload your trade license and identity for human review; offers open once you are approved.") },
    { title: L("نافس على الطلبات", "Compete on requests"), description: L("قدّم عروضك بأسماء مستعارة، واربط بنود العرض بمنتجات الكتالوج.", "Submit offers under an alias and link offer lines to your catalog products.") },
    { title: L("سلّم واكسب الثقة", "Deliver & earn trust"), description: L("نفّذ الأمر وتابع الشحن والفواتير والمرتجعات، واكسب تقييمات من مشاريع مكتملة.", "Fulfil the order, track dispatch, invoices and returns, and earn reviews from completed projects.") },
  ];
  return (
    <div className="container py-8 sm:py-12">
      <section className="mb-14 grid items-center gap-10 rounded-2xl border border-border bg-card p-6 sm:p-9 lg:grid-cols-[1.1fr_0.9fr] lg:p-12">
        <div>
          <Tag tone="teal" className="mb-5">{t("nav.forSuppliers")}</Tag>
          <h1 className="text-3xl font-bold leading-tight text-foreground sm:text-5xl">{L("بضاعتك أمام من يحتاجها فعلاً.", "Your goods in front of buyers who need them.")}</h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-muted-foreground">{L("للموردين والتجار وموزعي المواد والمعدات: استقبل طلبات توريد من الأفراد والشركات ومقدمي الخدمات، ونافس بعرضك لا بعلاقاتك، وأدِر الكتالوج والمخزون والأوامر من مكان واحد.", "For suppliers, merchants and distributors of materials and equipment: receive supply requests from individuals, companies and service providers, compete on your offer rather than your contacts, and run catalog, stock and orders in one place.")}</p>
          <div className="mt-7 flex flex-wrap gap-3"><SessionLink next="/supplier/register" size="lg">{L("سجّل كمورد", "Register as a supplier")}</SessionLink><CtaLink href="/how-it-works">{t("nav.howItWorks")}</CtaLink></div>
          <p className="mt-5 flex items-center gap-2 text-xs text-muted-foreground"><ShieldCheck className="size-4 text-teal" aria-hidden />{t("flags.free")}</p>
        </div>
        <div className="relative overflow-hidden rounded-2xl bg-navy p-6 text-white sm:p-8" aria-label={L("مثال توضيحي لأمر توريد", "Illustrative supply order")}>
          <div className="pointer-events-none absolute -end-12 -top-12 size-48 rounded-full border border-teal/25" aria-hidden />
          <div className="relative">
            <div className="mb-5 flex items-center justify-between gap-3"><span className="grid size-12 place-items-center rounded-xl bg-white/5"><Boxes className="size-6 text-teal-300" aria-hidden /></span><span className="rounded-full bg-white/5 px-2.5 py-1 text-[10px] text-slate-300">{L("مثال توضيحي", "Illustration")}</span></div>
            <h2 className="text-lg font-bold">{L("أمر توريد — مواد تكييف", "Supply order — HVAC materials")}</h2>
            <ul className="mt-5 space-y-2.5">
              {[[L("وحدات سبليت 2 طن", "2-ton split units"), "12", L("شُحن", "Dispatched")], [L("أنابيب نحاس 3/8", "3/8 copper pipe"), "180 m", L("شحن جزئي", "Partial")], [L("دعامات تثبيت", "Mounting brackets"), "24", L("بانتظار الشحن", "Awaiting dispatch")]].map(([item, qty, state], index) => (
                <li key={item} className="flex items-center justify-between gap-3 rounded-lg border border-white/10 bg-white/5 px-4 py-3 text-sm">
                  <span className="min-w-0 truncate">{item} <span className="text-slate-400" dir="ltr">× {qty}</span></span>
                  <span className={index === 0 ? "shrink-0 text-[11px] text-teal-200" : index === 1 ? "shrink-0 text-[11px] text-gold" : "shrink-0 text-[11px] text-slate-400"}>{state}</span>
                </li>
              ))}
            </ul>
            <div className="mt-6 flex items-center gap-2 border-t border-white/10 pt-5 text-xs text-slate-300"><RotateCcw className="size-4 text-teal-300" aria-hidden />{L("كل حركة مخزون مسجلة ويمكن تتبعها.", "Every stock movement is recorded and traceable.")}</div>
          </div>
        </div>
      </section>

      <section className="mb-14 sm:mb-20">
        <Heading eyebrow={L("من أين تأتي الطلبات", "Where requests come from")} title={L("مصدران للطلب في منصة واحدة", "Two sources of demand on one platform")} />
        <ul className="grid gap-4 md:grid-cols-2">
          {demand.map((item) => { const Icon = item.icon; return (
            <li key={item.title} className="surface flex gap-4 p-6"><span className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent text-teal"><Icon className="size-6" aria-hidden /></span><div><h3 className="text-base font-semibold text-foreground">{item.title}</h3><p className="mt-2 text-sm leading-relaxed text-muted-foreground">{item.body}</p></div></li>
          ); })}
        </ul>
      </section>

      <section className="mb-14 sm:mb-20">
        <Heading eyebrow={L("مساحة المورد", "Supplier workspace")} title={L("كل ما تحتاجه لإدارة البيع والتوريد", "Everything to run sales and supply")} description={L("أدوات جاهزة داخل حسابك، دون أنظمة منفصلة.", "Ready-made tools in your account, with no separate systems.")} />
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tools.map((item) => { const Icon = item.icon; return (
            <li key={item.title} className="surface p-6"><span className="grid size-11 place-items-center rounded-xl bg-navy text-teal-300 dark:bg-white/5"><Icon className="size-5" aria-hidden /></span><h3 className="mt-4 text-base font-semibold text-foreground">{item.title}</h3><p className="mt-2 text-sm leading-relaxed text-muted-foreground">{item.body}</p></li>
          ); })}
        </ul>
      </section>

      <section className="mb-14 sm:mb-20"><Heading title={L("من التسجيل إلى أول أمر توريد", "From sign-up to your first supply order")} /><ProcessSteps steps={steps} /></section>

      <section className="grid gap-5 lg:grid-cols-2">
        <Note tone="privacy" title={L("المنافسة مجهولة الهوية", "Anonymous competition")}><p>{t("p.anonymous")}</p><p className="mt-3">{L("لا تضع اسم متجرك أو وسيلة اتصال في نص العرض قبل الترسية؛ يتحقق الخادم من النص ويحجبه عند وجود تسريب.", "Do not put your store name or contact details in offer text before award; the server checks and blocks identity leaks.")}</p></Note>
        <Note tone="legal"><p>{t("m.noFunds")}</p><p className="mt-3">{t("m.noTaxInvoice")}</p></Note>
      </section>

      <div className="mt-10 flex flex-col items-start justify-between gap-5 rounded-2xl border border-border bg-card p-6 sm:flex-row sm:items-center">
        <div><h2 className="text-xl font-bold text-foreground">{L("جاهز لعرض بضاعتك؟", "Ready to put your goods forward?")}</h2><p className="mt-1 text-sm text-muted-foreground">{L("سجّل كمورد، أضف منتجاتك، ثم وثّق نشاطك.", "Register as a supplier, add your products, then get verified.")}</p></div>
        <div className="flex flex-wrap items-center gap-4"><SessionLink next="/supplier/register" size="lg">{L("سجّل كمورد", "Register as a supplier")}</SessionLink><TextLink href="/providers/join">{L("تقدم خدمات؟ سجّل كمزود", "Offer services? Join as a provider")}</TextLink></div>
      </div>
      <p className="mt-6 text-center text-xs text-muted-foreground"><Link href="/page/provider-policy" className="underline underline-offset-4 hover:text-teal">{L("اقرأ سياسة مقدمي الخدمات والموردين", "Read the provider & supplier policy")}</Link></p>
    </div>
  );
}
