import { useState } from "react";
import { toast } from "sonner";
import { CheckCircle2 } from "lucide-react";
import { ErrorState, Note, PageHeader, PageSkeleton, Section } from "@/components/app/ui";
import { PhoneSignIn } from "@/components/app/PhoneSignIn";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { fmtDate } from "@/lib/format";
import { trpc } from "@/lib/trpc";

function formatUae(e164: string) {
  const m = /^\+971(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+971 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

export default function PhoneSettings() {
  const { L, locale } = useI18n();
  const q = trpc.auth.phone.mine.useQuery();
  const [editing, setEditing] = useState(false);

  if (q.isLoading) return <PageSkeleton />;
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;

  return (
    <div className="space-y-5">
      <PageHeader title={L("رقم الموبايل", "Mobile number")} subtitle={L("رقم موثّق تستطيع الدخول به إلى لبيبد برمز SMS.", "A verified number you can use to sign in to LabiBid with an SMS code.")} />
      {!d.available && <Note tone="warn">{L("الدخول برقم الموبايل غير مفعّل على المنصة حالياً.", "Phone sign-in is not active on the platform yet.")}</Note>}
      <Section title={L("الرقم الحالي", "Current number")}>
        {d.phone ? (
          <div className="flex flex-wrap items-center gap-3">
            <CheckCircle2 className="size-5 text-teal" aria-hidden />
            <span dir="ltr" className="text-lg font-semibold">{formatUae(d.phone)}</span>
            {d.verifiedAt && <span className="text-sm text-muted-foreground">{L("موثّق في", "Verified on")} {fmtDate(d.verifiedAt, locale)}</span>}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{L("لا يوجد رقم موبايل موثّق في حسابك.", "Your account has no verified mobile number.")}</p>
        )}
        {d.signsInWithPhoneOnly && <p className="mt-3 text-xs text-muted-foreground">{L("تدخل إلى حسابك بهذا الرقم. عند تغييره ستدخل بالرقم الجديد فقط.", "You sign in with this number. After a change, only the new number signs you in.")}</p>}
        {d.available && (
          <div className="mt-5 border-t border-border pt-5">
            {editing ? (
              <div className="space-y-3">
                <PhoneSignIn mode="link" onDone={() => { setEditing(false); toast.success(L("تم توثيق الرقم", "Number verified")); }} />
                <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>{L("إلغاء", "Cancel")}</Button>
              </div>
            ) : (
              <Button variant="outline" onClick={() => setEditing(true)}>{d.phone ? L("تغيير الرقم", "Change number") : L("إضافة رقم موبايل", "Add a mobile number")}</Button>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}
