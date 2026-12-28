import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { errMsg } from "@/lib/format";
import { useMe } from "@/lib/me";
import { trpc } from "@/lib/trpc";

/**
 * A bar at the bottom of the page asking a signed-in person to accept the current terms and privacy policy
 * (first sign-in, or after LabiBid publishes a version that needs consent again). It does not block the page;
 * it stays until accepted, and the first-visit tour waits for it.
 */
export function TermsGate() {
  const { L, locale } = useI18n();
  const me = useMe();
  const utils = trpc.useUtils();
  const pending = me.data?.pendingTerms ?? [];
  const accept = trpc.legal.accept.useMutation({
    onSuccess: () => void utils.me.bootstrap.invalidate(),
    onError: (e) => { toast.error(errMsg(e)); void utils.me.bootstrap.invalidate(); },
  });
  if (!me.data || me.data.staff || !pending.length) return null;
  const updated = pending.some((p) => p.version > 1);
  const links = pending.map((p, i) => (
    <span key={p.slug}>
      {i > 0 && L(" و", " and ")}
      <a href={`/page/${p.slug}`} target="_blank" rel="noopener" className="font-medium text-teal underline underline-offset-4">{locale === "ar" ? p.titleAr : p.titleEn}</a>
    </span>
  ));
  return (
    <div
      role="region"
      aria-label={L("الموافقة على الشروط", "Accept the terms")}
      data-testid="terms-gate"
      className="fixed inset-x-0 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] z-40 border-t border-border bg-card/95 px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.08)] backdrop-blur lg:bottom-0 lg:start-64"
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm leading-6 text-foreground">
          {updated ? L("حدّثنا ", "We updated ") : null}
          {updated ? links : <>{L("باستخدامك لبيبد توافق على ", "By using LabiBid you agree to ")}{links}</>}
          {updated ? L(". بالضغط على «موافق» توافق على النسخة الجديدة.", ". Press “Accept” to agree to the new version.") : L(".", ".")}
        </p>
        <Button
          size="sm"
          className="shrink-0 self-end sm:self-auto"
          data-testid="terms-accept"
          disabled={accept.isPending}
          onClick={() => accept.mutate({ items: pending.map((p) => ({ slug: p.slug as "terms" | "privacy", version: p.version })) })}
        >
          {L("موافق", "Accept")}
        </Button>
      </div>
    </div>
  );
}
