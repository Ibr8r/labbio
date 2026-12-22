import { useState } from "react";
import { toast } from "sonner";
import { ScrollText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/i18n";
import { errMsg } from "@/lib/format";
import { useMe } from "@/lib/me";
import { trpc } from "@/lib/trpc";

/**
 * Asks a signed-in person to accept the current terms and privacy policy before going on
 * (first sign-in, or after labbio publishes a version that needs consent again). Cannot be dismissed.
 */
export function TermsGate() {
  const { L, locale } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const [checked, setChecked] = useState(false);
  const pending = me.data?.pendingTerms ?? [];
  const accept = trpc.legal.accept.useMutation({
    onSuccess: () => { setChecked(false); void utils.me.bootstrap.invalidate(); },
    onError: (e) => { toast.error(errMsg(e)); void utils.me.bootstrap.invalidate(); },
  });
  if (!me.data || me.data.staff || !pending.length) return null;
  const updated = pending.some((p) => p.version > 1);
  return (
    <Dialog open>
      <DialogContent className="sm:max-w-lg" data-testid="terms-gate" onEscapeKeyDown={(e) => e.preventDefault()} onPointerDownOutside={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()} showCloseButton={false}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ScrollText className="size-5 text-teal" aria-hidden />{updated ? L("حدّثنا الشروط", "We updated our terms") : L("قبل أن تبدأ", "Before you start")}</DialogTitle>
          <DialogDescription>
            {updated
              ? L("نشرنا نسخة جديدة. اقرأها ووافق عليها لتكمل استخدام labbio.", "We published a new version. Read it and accept it to keep using labbio.")
              : L("اقرأ الشروط وسياسة الخصوصية ووافق عليها لتستخدم labbio.", "Read and accept the terms and the privacy policy to use labbio.")}
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-2">
          {pending.map((p) => (
            <li key={p.slug}>
              <a href={`/page/${p.slug}`} target="_blank" rel="noopener" className="text-sm font-medium text-teal underline underline-offset-4">
                {locale === "ar" ? p.titleAr : p.titleEn}
              </a>
              {p.version > 1 && <span className="ms-2 text-xs text-muted-foreground">{L(`النسخة ${p.version}`, `Version ${p.version}`)}</span>}
            </li>
          ))}
        </ul>
        <label className="flex items-start gap-3 text-sm" htmlFor="terms-agree">
          <Checkbox id="terms-agree" checked={checked} onCheckedChange={(v) => setChecked(v === true)} data-testid="terms-agree" />
          <span>{L("قرأت ما سبق وأوافق عليه.", "I have read the above and I agree to it.")}</span>
        </label>
        <DialogFooter>
          <Button data-testid="terms-accept" disabled={!checked || accept.isPending} onClick={() => accept.mutate({ items: pending.map((p) => ({ slug: p.slug as "terms" | "privacy", version: p.version })) })}>
            {L("موافق، تابع", "Accept and continue")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
