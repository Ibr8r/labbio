import { useState } from "react";
import { Redirect, useSearch } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errMsg } from "@/lib/format";
import { trpc } from "@/lib/trpc";
import { ErrorState, Field, PageHeader, PageSkeleton } from "@/components/app/ui";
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
      <PageHeader title={L("اسمك وصورتك", "Your name and photo")} subtitle={L("اسمك وصورة حسابك الشخصي. لكل شركة شعارها في «ملف المنشأة»، ولحسابك كمزوّد شعاره في «الملف التعريفي».", "Your name and your personal account's photo. Each company has its logo in its company profile, and your provider account has its logo in its public profile.")} />
      <NameCard current={me.data.user.name ?? ""} />
      <ProfilePhoto hasPhoto={Boolean(me.data.user.hasAvatar)} />
    </div>
  );
}

/** The person's own name, shown to the platform team and on documents after award; neighbours and providers never see it before award. */
function NameCard({ current }: { current: string }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const [name, setName] = useState(current);
  const save = trpc.auth.phone.setName.useMutation({ onSuccess: () => { void utils.me.bootstrap.invalidate(); void utils.auth.me.invalidate(); toast.success(L("حُفظ اسمك.", "Your name was saved.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const clean = name.trim();
  return (
    <section className="surface space-y-3 p-5" data-testid="name-card">
      <Field label={L("اسمك", "Your name")} htmlFor="my-name" hint={L("لا يظهر اسمك لمزوّدي الخدمة قبل الترسية، ولا للجيران في «حارتي».", "Providers do not see your name before award, and neighbours never see it in My neighbourhood.")}>
        <Input id="my-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoComplete="name" />
      </Field>
      <Button size="sm" data-testid="name-save" disabled={clean.length < 2 || clean === current.trim() || save.isPending} onClick={() => save.mutate({ name: clean })}>{L("حفظ الاسم", "Save name")}</Button>
    </section>
  );
}
