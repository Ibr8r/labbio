import { Redirect, useSearch } from "wouter";
import { ErrorState, PageHeader, PageSkeleton } from "@/components/app/ui";
import { ProfilePhoto } from "@/components/app/ProfilePhoto";
import { accountPageWs, settingsHome } from "@/components/app/SettingsTabs";
import { useI18n } from "@/i18n";
import { useMe } from "@/lib/me";

/** The personal account's photo. Opened from another account, it goes to that account's own profile (where its logo is). */
export default function PhotoSettings() {
  const { L } = useI18n();
  const me = useMe();
  const ws = accountPageWs(useSearch());
  if (ws !== "buyer") return <Redirect to={settingsHome(ws)} />;
  if (me.isLoading) return <PageSkeleton />;
  if (me.error || !me.data) return <ErrorState error={me.error} onRetry={() => void me.refetch?.()} />;
  return (
    <div className="space-y-5">
      <PageHeader title={L("صورتك الشخصية", "Your photo")} subtitle={L("صورة حسابك الشخصي. لكل شركة شعارها في «ملف المنشأة»، ولحسابك كمزوّد شعاره في «الملف التعريفي».", "Your personal account's photo. Each company has its logo in its company profile, and your provider account has its logo in its public profile.")} />
      <ProfilePhoto hasPhoto={Boolean(me.data.user.hasAvatar)} />
    </div>
  );
}
