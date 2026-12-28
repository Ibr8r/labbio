import { toast } from "sonner";
import { Copy, Gift, UserPlus } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { ErrorState, Note, PageHeader, PageSkeleton, Section } from "@/components/app/ui";
import { ShareLink } from "@/components/app/CalendarShare";

/** «ادعُ غيرك»: the person's own invite link and how many joined through it. No rewards or money. */
export default function InviteSettings() {
  const { L, locale } = useI18n();
  const q = trpc.invite.mine.useQuery();
  if (q.isLoading) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return null;
  const d = q.data;
  const url = `${window.location.origin}${d.path}`;
  return (
    <div className="space-y-5" data-testid="invite-page">
      <PageHeader title={L("ادعُ غيرك", "Invite others")} subtitle={L("شارك رابطك الشخصي مع من يحتاج خدمة أو يقدّمها، وتابع كم شخصاً انضم عبره.", "Share your personal link with people who need or offer a service, and see how many joined through it.")} />
      <Section title={L("رابطك الشخصي", "Your personal link")}>
        <div className="flex flex-wrap items-center gap-2">
          <code dir="ltr" data-testid="invite-link" className="min-w-0 break-all rounded-lg bg-muted px-3 py-2 text-sm">{url}</code>
          <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard?.writeText(url); toast.success(L("نُسخ الرابط", "Link copied")); }}><Copy className="size-4" aria-hidden />{L("نسخ", "Copy")}</Button>
          <ShareLink path={d.path} text={L("أستخدم لبيبد لطلب الخدمات ومقارنة العروض. انضم من هنا:", "I use LabiBid to request services and compare offers. Join here:")} testId="invite-share" />
        </div>
      </Section>
      <div className="grid gap-4 sm:grid-cols-2">
        <Section title={L("انضموا عبر رابطك", "Joined through your link")}>
          <p className="flex items-center gap-3 text-3xl font-bold" data-testid="invite-joined"><UserPlus className="size-6 text-teal-600" aria-hidden />{d.joined}</p>
          <p className="mt-1 text-xs text-muted-foreground">{d.lastJoinedAt ? L(`آخرهم في ${fmtDate(d.lastJoinedAt, locale)}`, `Latest on ${fmtDate(d.lastJoinedAt, locale)}`) : L("لم ينضم أحد بعد.", "Nobody has joined yet.")}</p>
        </Section>
        <Section title={L("بدؤوا الاستخدام", "Started using it")}>
          <p className="text-3xl font-bold" data-testid="invite-active">{d.active}</p>
          <p className="mt-1 text-xs text-muted-foreground">{L("نشروا طلباً أو قدّموا عرضاً.", "Posted a request or sent an offer.")}</p>
        </Section>
      </div>
      <Note icon={<Gift className="size-4" />}>{L("الدعوة للتعريف فقط: لا مكافآت ولا نقاط ولا مبالغ. لا نعرض أسماء من انضموا ولا بياناتهم، ويُحسب الشخص إذا أنشأ حسابه خلال 7 أيام من فتح رابطك.", "Invites are for spreading the word only: no rewards, points or money. We do not show who joined or their details; a person counts if they create their account within 7 days of opening your link.")}</Note>
    </div>
  );
}
