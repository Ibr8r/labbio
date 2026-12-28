import { useRef, useState } from "react";
import { ImageUp, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { useI18n } from "@/i18n";
import { errMsg } from "@/lib/format";
import { uploadFiles } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Section, Spinner } from "@/components/app/ui";
import { cn } from "@/lib/utils";

/** A round party image (photo or logo) with the name's first letter when there is none, or when it cannot load. */
export function PartyImage({ src, name, className }: { src: string | null | undefined; name?: string | null; className?: string }) {
  const [failed, setFailed] = useState(false);
  const letter = (name ?? "").trim().charAt(0).toUpperCase();
  return (
    <span className={cn("inline-flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted text-xs font-bold text-muted-foreground", className)} data-testid="party-image">
      {src && !failed ? <img src={src} alt="" className="size-full object-cover" onError={() => setFailed(true)} /> : letter || <UserRound className="size-4" aria-hidden />}
    </span>
  );
}

type ImageSettingProps = {
  has: boolean;
  /** where the image is served from (a version is added to refresh it) */
  src: string;
  context: "avatar" | "provider_logo";
  removeUrl: string;
  title: string;
  description: string;
  addLabel: string;
  changeLabel: string;
  round?: boolean;
  testId: string;
};

/** One account's own image (a person's photo or an account logo): upload, change or remove. */
function ImageSetting({ has, src, context, removeUrl, title, description, addLabel, changeLabel, round = false, testId }: ImageSettingProps) {
  const { L, t } = useI18n();
  const qc = useQueryClient();
  const [version, setVersion] = useState(() => Date.now());
  const [ok, setOk] = useState(has);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const refresh = () => { setVersion(Date.now()); void qc.invalidateQueries(); };
  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast.error(L("الصورة يجب ألا تتجاوز 2 ميغابايت", "The image must be 2 MB or smaller")); return; }
    setBusy(true);
    try {
      await uploadFiles([file], { context });
      setOk(true);
      refresh();
      toast.success(L("تم الحفظ", "Saved"));
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  async function onRemove() {
    setBusy(true);
    try {
      const r = await fetch(removeUrl, { method: "DELETE", credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? "Remove failed");
      setOk(false);
      refresh();
      toast.success(L("تم الحذف", "Removed"));
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={title} description={description}>
      <div className="flex flex-col items-center gap-4" data-testid={testId}>
        <div className={cn("flex size-32 items-center justify-center overflow-hidden border border-border bg-muted/40", round ? "rounded-full" : "rounded-2xl")}>
          {ok ? (
            <img src={`${src}?v=${version}`} alt={title} className={cn("size-full", round ? "object-cover" : "object-contain")} onError={() => setOk(false)} />
          ) : round ? (
            <UserRound className="size-12 text-muted-foreground" aria-hidden />
          ) : (
            <ImageUp className="size-10 text-muted-foreground" aria-hidden />
          )}
        </div>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-label={title} data-testid={`${testId}-input`} onChange={(e) => void onFile(e.target.files?.[0])} disabled={busy} />
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Spinner /> : <ImageUp className="size-4" aria-hidden />}
            {ok ? changeLabel : addLabel}
          </Button>
          {ok && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void onRemove()} data-testid={`${testId}-remove`}>
              <Trash2 className="size-4" aria-hidden /> {L("حذف", "Remove")}
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
}

/** The personal account's photo. It belongs to that account only: company, merchant and provider accounts use their own logo. */
export function ProfilePhoto({ hasPhoto }: { hasPhoto: boolean }) {
  const { L } = useI18n();
  return (
    <ImageSetting
      has={hasPhoto} src="/api/users/me/avatar" context="avatar" removeUrl="/api/users/me/avatar" round testId="profile-photo"
      title={L("صورتك الشخصية", "Your photo")}
      description={L("لحسابك الشخصي فقط، ولا تظهر في حسابات شركاتك أو حسابك كمزوّد. PNG أو JPEG أو WebP حتى 2 ميغابايت، ويراها الطرف الآخر بعد الترسية فقط.", "For your personal account only; it does not appear in your company or provider accounts. PNG, JPEG or WebP up to 2 MB, seen by the other party only after award.")}
      addLabel={L("أضف صورتك", "Add your photo")} changeLabel={L("تغيير الصورة", "Change photo")}
    />
  );
}

/** An independent provider's own logo (a provider company uses its company logo). */
export function ProviderLogo({ profileId, hasLogo }: { profileId: string; hasLogo: boolean }) {
  const { L } = useI18n();
  return (
    <ImageSetting
      has={hasLogo} src={`/api/providers/${profileId}/image`} context="provider_logo" removeUrl="/api/providers/mine/logo" testId="provider-logo"
      title={L("شعارك", "Your logo")}
      description={L("شعار نشاطك كمزوّد خدمة، منفصل عن صورتك الشخصية. PNG أو JPEG أو WebP حتى 2 ميغابايت، ويراه العميل بعد الترسية فقط وفي صفحتك العامة.", "Your business logo as a provider, separate from your personal photo. PNG, JPEG or WebP up to 2 MB, seen by the client only after award and on your public page.")}
      addLabel={L("أضف شعارك", "Add your logo")} changeLabel={L("تغيير الشعار", "Change logo")}
    />
  );
}
