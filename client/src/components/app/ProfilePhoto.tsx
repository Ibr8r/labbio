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

/** The person's own photo: upload, change or remove. Same in every account; the other party sees it only after award. */
export function ProfilePhoto({ hasPhoto, title }: { hasPhoto: boolean; title?: string }) {
  const { L, t } = useI18n();
  const qc = useQueryClient();
  const [version, setVersion] = useState(() => Date.now());
  const [ok, setOk] = useState(hasPhoto);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const refresh = () => { setVersion(Date.now()); void qc.invalidateQueries(); };
  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast.error(L("الصورة يجب ألا تتجاوز 2 ميغابايت", "The photo must be 2 MB or smaller")); return; }
    setBusy(true);
    try {
      await uploadFiles([file], { context: "avatar" });
      setOk(true);
      refresh();
      toast.success(L("تم تحديث صورتك", "Photo updated"));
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
      const r = await fetch("/api/users/me/avatar", { method: "DELETE", credentials: "include" });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? "Remove failed");
      setOk(false);
      refresh();
      toast.success(L("حُذفت صورتك", "Photo removed"));
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Section title={title ?? L("صورتك الشخصية", "Your photo")} description={L("PNG أو JPEG أو WebP حتى 2 ميغابايت. تظهر لك ولفريق لبيبد، وللطرف الآخر بعد الترسية فقط.", "PNG, JPEG or WebP up to 2 MB. Shown to you and the LabiBid team, and to the other party only after award.")}>
      <div className="flex flex-col items-center gap-4" data-testid="profile-photo">
        <div className="flex size-32 items-center justify-center overflow-hidden rounded-full border border-border bg-muted/40">
          {ok ? (
            <img src={`/api/users/me/avatar?v=${version}`} alt={L("صورتك الشخصية", "Your photo")} className="size-full object-cover" onError={() => setOk(false)} />
          ) : (
            <UserRound className="size-12 text-muted-foreground" aria-hidden />
          )}
        </div>
        <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-label={L("ملف الصورة", "Photo file")} data-testid="profile-photo-input" onChange={(e) => void onFile(e.target.files?.[0])} disabled={busy} />
        <div className="flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
            {busy ? <Spinner /> : <ImageUp className="size-4" aria-hidden />}
            {ok ? L("تغيير الصورة", "Change photo") : L("رفع صورة", "Upload photo")}
          </Button>
          {ok && (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void onRemove()} data-testid="profile-photo-remove">
              <Trash2 className="size-4" aria-hidden /> {L("حذف الصورة", "Remove photo")}
            </Button>
          )}
        </div>
      </div>
    </Section>
  );
}
