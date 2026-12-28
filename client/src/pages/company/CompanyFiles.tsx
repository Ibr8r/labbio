import { useRef, useState } from "react";
import { FileText, ImageUp, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { fileUrl, uploadFiles } from "@/lib/upload";
import { Button } from "@/components/ui/button";
import { Field, FileUploader, Note, Section, SimpleSelect, SkeletonRows, Spinner, StatusBadge, Tag } from "@/components/app/ui";

/** Company logo: part of the company profile. Private to members and staff before award. */
export function CompanyLogo({ orgId, canManage, hasLogo }: { orgId: string; canManage: boolean; hasLogo: boolean }) {
  const { L, t } = useI18n();
  const [logoVersion, setLogoVersion] = useState(() => Date.now());
  const [logoOk, setLogoOk] = useState(hasLogo);
  const [logoBusy, setLogoBusy] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  async function onLogo(file: File | undefined) {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast.error(L("الشعار يجب ألا يتجاوز 2 ميغابايت", "The logo must be 2 MB or smaller")); return; }
    setLogoBusy(true);
    try {
      await uploadFiles([file], { context: "logo", orgId });
      setLogoOk(true);
      setLogoVersion(Date.now());
      toast.success(L("تم تحديث الشعار", "Logo updated"));
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      setLogoBusy(false);
      if (logoInput.current) logoInput.current.value = "";
    }
  }
  return (
    <Section title={L("شعار الشركة", "Company logo")} description={L("يظهر في حساب هذه الشركة فقط. PNG أو JPEG أو WebP حتى 2 ميغابايت، ولا يظهر للطرف الآخر قبل الترسية.", "Shown in this company account only. PNG, JPEG or WebP up to 2 MB; not shown to the other party before award.")}>
      <div className="flex flex-col items-center gap-4">
        <div className="flex size-32 items-center justify-center overflow-hidden rounded-2xl border border-border bg-muted/40">
          {logoOk ? (
            <img src={`/api/orgs/${orgId}/logo?v=${logoVersion}`} alt={L("شعار الشركة", "Company logo")} className="size-full object-contain" onError={() => setLogoOk(false)} />
          ) : (
            <ImageUp className="size-10 text-muted-foreground" aria-hidden />
          )}
        </div>
        <input ref={logoInput} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-label={L("ملف الشعار", "Logo file")} id={`logo-${orgId}`} onChange={(e) => void onLogo(e.target.files?.[0])} disabled={!canManage || logoBusy} />
        <Button type="button" variant="outline" disabled={!canManage || logoBusy} onClick={() => logoInput.current?.click()}>
          {logoBusy ? <Spinner /> : <ImageUp className="size-4" aria-hidden />}
          {logoOk ? L("تغيير الشعار", "Change logo") : L("أضف شعار الشركة", "Add the company logo")}
        </Button>
      </div>
    </Section>
  );
}
