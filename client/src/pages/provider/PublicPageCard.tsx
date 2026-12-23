import { Copy, ExternalLink, Globe } from "lucide-react";
import { ShareLink } from "@/components/app/CalendarShare";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Section } from "@/components/app/ui";

/** Opt-in public page: off by default, because publishing it shows the business name before any award. */
export function PublicPageCard({ profile }: { profile: { id: string; publicProfile: boolean; verificationStatus: string; status: string } }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const set = trpc.provider.setPublicProfile.useMutation({
    onSuccess: (r) => {
      void utils.provider.profile.invalidate();
      void utils.auth.me.invalidate();
      toast.success(r.on ? (r.live ? L("صفحتك العامة منشورة الآن.", "Your public page is live.") : L("فُعّلت الصفحة، وتظهر بعد توثيق حسابك.", "Turned on: it appears once your account is verified.")) : L("أُخفيت صفحتك العامة.", "Your public page is hidden."));
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const path = `/providers/${profile.id}`;
  const url = `${window.location.origin}${path}`;
  const verified = profile.verificationStatus === "verified" && profile.status === "active";
  const live = profile.publicProfile && verified;
  return <Section title={L("صفحتك العامة", "Your public page")} description={L("اختياري. صفحة تعريف بنشاطك يراها أي زائر، بدون بيانات تواصل.", "Optional. A page about your business that any visitor can open, without contact details.")}>
    <div data-testid="public-page-card" className="space-y-3 text-sm">
      <label className="flex items-start justify-between gap-3">
        <span><span className="font-medium">{L("نشر صفحتي العامة", "Publish my public page")}</span><span className="mt-1 block text-xs text-muted-foreground">{L("تظهر: اسم النشاط، التخصصات، مناطق الخدمة، المشاريع المكتملة، التقييم، سرعة الرد، والنبذة. لا تظهر: الهاتف والبريد والعنوان والموقع ورقم الترخيص.", "Shown: business name, specialties, service areas, completed projects, rating, reply speed and about. Not shown: phone, email, address, website and licence number.")}</span></span>
        <Switch data-testid="public-page-toggle" checked={profile.publicProfile} disabled={set.isPending} onCheckedChange={(on) => set.mutate({ on })} aria-label={L("نشر صفحتي العامة", "Publish my public page")} />
      </label>
      <p className="rounded-lg bg-muted/50 p-2.5 text-xs text-muted-foreground">{L("عروضك تبقى مجهولة الاسم قبل الترسية. لكن وصفك المختصر ونبذتك وأرقامك (التقييم والخبرة والمشاريع) تظهر في الصفحة وعلى عروضك، فقد يتعرّف مشترٍ على عرضك منها.", "Your offers stay anonymous before award. Your headline, about text and figures (rating, experience, projects) appear both on the page and on your offers, so a buyer may recognise your offer from them.")}</p>
      {profile.publicProfile && !verified && <p className="text-xs text-amber-700 dark:text-amber-300">{L("الصفحة مفعّلة لكنها لا تظهر قبل توثيق حسابك.", "Turned on, but hidden until your account is verified.")}</p>}
      {live && <div className="flex flex-wrap gap-2">
        <Button asChild size="sm" variant="outline"><a href={path} target="_blank" rel="noreferrer" data-testid="public-page-open"><ExternalLink className="size-4" aria-hidden />{L("فتح الصفحة", "Open page")}</a></Button>
        <ShareLink path={path} text={L("صفحتي على لبيبد", "My page on LabiBid")} testId="public-page-share" />
        <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard?.writeText(url).then(() => toast.success(L("نُسخ الرابط", "Link copied")), () => toast.error(L("تعذّر النسخ", "Could not copy"))); }}><Copy className="size-4" aria-hidden />{L("نسخ الرابط", "Copy link")}</Button>
      </div>}
      {!profile.publicProfile && <p className="flex items-center gap-1.5 text-xs text-muted-foreground"><Globe className="size-3.5" aria-hidden />{L("مخفية الآن: لا يظهر اسمك لأحد قبل الترسية.", "Hidden now: nobody sees your name before an award.")}</p>}
    </div>
  </Section>;
}
