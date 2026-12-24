import { ErrorState, PageHeader, PageSkeleton } from "@/components/app/ui";
import { ProfilePhoto } from "@/components/app/ProfilePhoto";
import { useI18n } from "@/i18n";
import { useMe } from "@/lib/me";

export default function PhotoSettings() {
  const { L } = useI18n();
  const me = useMe();
  if (me.isLoading) return <PageSkeleton />;
  if (me.error || !me.data) return <ErrorState error={me.error} onRetry={() => void me.refetch?.()} />;
  return (
    <div className="space-y-5">
      <PageHeader title={L("الصورة الشخصية", "Profile photo")} subtitle={L("صورة واحدة لك في كل حساباتك. شعار الشركة يُرفع من ملف المنشأة.", "One photo for you in all your accounts. A company logo is uploaded from the company profile.")} />
      <ProfilePhoto hasPhoto={Boolean(me.data.user.hasAvatar)} />
    </div>
  );
}
