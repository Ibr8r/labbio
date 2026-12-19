import { toast } from "sonner";
import { ErrorState, Note, PageHeader, PageSkeleton, Section } from "@/components/app/ui";
import { Switch } from "@/components/ui/switch";
import { useI18n } from "@/i18n";
import { errMsg } from "@/lib/format";
import { trpc } from "@/lib/trpc";

type Category = "opportunities" | "offers" | "auctions" | "messages" | "deals" | "account";

const LABELS: Record<Category, { ar: string; en: string; dAr: string; dEn: string }> = {
  opportunities: { ar: "فرص جديدة", en: "New opportunities", dAr: "طلبات جديدة تطابق خدماتك ومناطقك (لمقدمي الخدمات).", dEn: "New requests that match your services and areas (providers)." },
  offers: { ar: "العروض والطلبات", en: "Offers and requests", dAr: "عروض جديدة أو معدلة، إغلاق الطلبات، الموافقات الداخلية وتغييرات الطلب.", dEn: "New or revised offers, request closing, internal approvals and request changes." },
  auctions: { ar: "المزادات العكسية", en: "Reverse auctions", dAr: "بدء المزاد وانتهاؤه وتمديده وتغير ترتيبك. تُجمع الرسائل المتكررة في رسالة واحدة كل 30 دقيقة.", dEn: "Auction start, end, extensions and rank changes. Frequent updates are grouped into one email per 30 minutes." },
  messages: { ar: "الرسائل", en: "Messages", dAr: "تنبيه برسالة جديدة دون نصها؛ يبقى النص داخل المنصة. رسالة واحدة كل 15 دقيقة لكل محادثة.", dEn: "An alert for a new message without its text; the text stays in the platform. At most one email per conversation every 15 minutes." },
  deals: { ar: "الصفقات والمشاريع", en: "Deals and projects", dAr: "الترسية والعقود والمشاريع والتسليم والفواتير والمدفوعات والتقييمات والنزاعات.", dEn: "Awards, contracts, projects, deliveries, invoices, payments, reviews and disputes." },
  account: { ar: "الحساب والأمان", en: "Account and security", dAr: "التحقق وحالة الحساب وتذاكر الدعم. لا يمكن إيقافها.", dEn: "Verification, account status and support tickets. These cannot be turned off." },
};

export default function NotificationSettings() {
  const { L } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.notification.emailPrefs.useQuery();
  const save = trpc.notification.setEmailPref.useMutation({
    onSuccess: () => {
      void utils.notification.emailPrefs.invalidate();
      toast.success(L("حُفظ التفضيل", "Preference saved"));
    },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (q.isLoading) return <PageSkeleton />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data;

  return (
    <div className="space-y-5">
      <PageHeader title={L("إشعارات البريد الإلكتروني", "Email notifications")} subtitle={L("اختر ما يصلك بالبريد. تبقى كل الإشعارات داخل المنصة كما هي.", "Choose what reaches your inbox. Every in-app notification stays as it is.")} />
      {!data.emailActive && (
        <Note tone="warn">{L("إرسال البريد غير مفعّل على المنصة حالياً. تُحفظ تفضيلاتك وتُطبّق عند تفعيله.", "Email delivery is not active on the platform yet. Your preferences are saved and apply once it is enabled.")}</Note>
      )}
      <Section
        title={L("أنواع الرسائل", "Email types")}
        description={data.email ? <span>{L("تُرسل إلى", "Sent to")} <span dir="ltr" className="font-medium">{data.email}</span></span> : L("لا يوجد بريد إلكتروني مسجل في حسابك.", "Your account has no email address.")}
      >
        <ul className="divide-y divide-border">
          {data.categories.map((c) => {
            const label = LABELS[c.category as Category];
            const id = `email-pref-${c.category}`;
            return (
              <li key={c.category} className="flex items-start justify-between gap-4 py-4 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <label htmlFor={id} className="font-medium">{L(label.ar, label.en)}</label>
                  <p className="mt-0.5 text-sm text-muted-foreground">{L(label.dAr, label.dEn)}</p>
                </div>
                <Switch
                  id={id}
                  checked={c.enabled}
                  disabled={c.mandatory || save.isPending}
                  onCheckedChange={(enabled) => save.mutate({ category: c.category, enabled })}
                  aria-describedby={c.mandatory ? `${id}-locked` : undefined}
                />
                {c.mandatory && <span id={`${id}-locked`} className="sr-only">{L("لا يمكن إيقافها", "Cannot be turned off")}</span>}
              </li>
            );
          })}
        </ul>
      </Section>
    </div>
  );
}
