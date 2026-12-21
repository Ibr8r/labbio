import {
  ArrowRight,
  BriefcaseBusiness,
  CheckCircle2,
  Sparkles,
} from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { PageHeader, Section } from "@/components/app/ui";

type Props = {
  onSelect: (flow: "quick" | "professional") => void;
  onBack: () => void;
};

export default function RequestModes({ onSelect, onBack }: Props) {
  const { L } = useI18n();
  return (
    <div className="space-y-6">
      <PageHeader
        title={L("كيف تحب أن تبدأ؟", "How would you like to start?")}
        subtitle={L(
          "اختر تجربة مناسبة لاحتياجك. كلا المسارين يستخدمان نفس الصلاحيات والموافقات والحفظ الآمن.",
          "Choose the experience that fits your need. Both paths use the same permissions, approvals and secure saving."
        )}
        back={
          <button
            type="button"
            onClick={onBack}
            className="text-sm text-muted-foreground hover:text-teal"
          >
            {L("العودة إلى الطلبات", "Back to requests")}
          </button>
        }
      />
      <Section
        title={L("اختر طريقة إنشاء الطلب", "Choose a request creation path")}
      >
        <div className="grid gap-5 lg:grid-cols-2">
          <article className="group rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-card p-6 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:border-emerald-900/70 dark:from-emerald-950/30">
            <div className="flex items-start justify-between gap-4">
              <div className="flex size-12 items-center justify-center rounded-xl bg-emerald-600 text-white shadow-sm">
                <Sparkles className="size-6" aria-hidden />
              </div>
              <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200">
                {L("3 خطوات", "3 steps")}
              </span>
            </div>
            <h2 className="mt-5 text-2xl font-bold text-emerald-950 dark:text-emerald-100">
              {L("طلب سريع", "Quick Request")}
            </h2>
            <p className="mt-2 text-muted-foreground">
              {L(
                "للأفراد والاحتياجات اليومية مثل إصلاح صنبور أو تنظيف منزل.",
                "For individuals and everyday needs such as fixing a tap or home cleaning."
              )}
            </p>
            <ul className="mt-5 space-y-2 text-sm text-foreground">
              <li className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 text-emerald-600" />
                {L(
                  "الخدمة والوصف والصور الاختيارية",
                  "Service, description and optional images"
                )}
              </li>
              <li className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 text-emerald-600" />
                {L("الموقع والموعد والميزانية", "Location, timing and budget")}
              </li>
              <li className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 text-emerald-600" />
                {L(
                  "مراجعة بسيطة واستقبال العروض",
                  "Simple review and receive offers"
                )}
              </li>
            </ul>
            <Button
              type="button"
              className="mt-6 w-full bg-emerald-600 text-white hover:bg-emerald-700"
              onClick={() => onSelect("quick")}
            >
              {L("ابدأ طلباً سريعاً", "Start a quick request")}
              <ArrowRight className="ms-auto size-4 rtl:rotate-180" />
            </Button>
          </article>
          <article className="group rounded-2xl border border-blue-200 bg-gradient-to-br from-blue-50 to-card p-6 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md dark:border-blue-900/70 dark:from-blue-950/30">
            <div className="flex items-start justify-between gap-4">
              <div className="flex size-12 items-center justify-center rounded-xl bg-blue-700 text-white shadow-sm">
                <BriefcaseBusiness className="size-6" aria-hidden />
              </div>
              <span className="rounded-full bg-blue-100 px-3 py-1 text-xs font-semibold text-blue-800 dark:bg-blue-900/60 dark:text-blue-200">
                {L("6 خطوات", "6 steps")}
              </span>
            </div>
            <h2 className="mt-5 text-2xl font-bold text-blue-950 dark:text-blue-100">
              {L("طلب احترافي", "Professional Request")}
            </h2>
            <p className="mt-2 text-muted-foreground">
              {L(
                "للشركات والمشاريع والتوريد والإيجار والخدمات الدورية، مع العروض المغلقة والمزاد العكسي.",
                "For companies, projects, supply, rental and recurring services, with sealed offers and reverse auctions."
              )}
            </p>
            <ul className="mt-5 space-y-2 text-sm text-foreground">
              <li className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 text-blue-700" />
                {L(
                  "المواصفات والكميات وملفات BOQ",
                  "Specifications, quantities and BOQ files"
                )}
              </li>
              <li className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 text-blue-700" />
                {L(
                  "المنافسة والمزاد ومعايير التقييم",
                  "Competition, auctions and evaluation criteria"
                )}
              </li>
              <li className="flex gap-2">
                <CheckCircle2 className="mt-0.5 size-4 text-blue-700" />
                {L(
                  "شروط الدفع والموافقات الداخلية",
                  "Payment terms and internal approvals"
                )}
              </li>
            </ul>
            <Button
              type="button"
              className="mt-6 w-full bg-blue-700 text-white hover:bg-blue-800"
              onClick={() => onSelect("professional")}
            >
              {L("ابدأ طلباً احترافياً", "Start a professional request")}
              <ArrowRight className="ms-auto size-4 rtl:rotate-180" />
            </Button>
          </article>
        </div>
      </Section>
    </div>
  );
}
