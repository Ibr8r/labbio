import { useBuyerBase } from "@/pages/shared/common";
import { useState } from "react";
import { useLocation } from "wouter";
import { RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/app/ui";

/** Requests whose cycle is over: the natural moment to «request again». */
export const REPEATABLE_STATUSES = ["completed", "in_progress", "awarded", "partially_awarded", "no_award", "expired", "cancelled", "closed"];

/**
 * «اطلب مرة ثانية» — copies a request into a new draft (server: request.duplicate) and opens it for review.
 * Nothing is published until the buyer reviews and publishes the draft.
 * `canInvite`: the buyer has a contract with the provider who did this job, so the copy can invite them.
 */
export function RepeatRequestButton({ id, canInvite = false, size = "sm", variant = "outline", className }: { id: string; canInvite?: boolean; size?: "sm" | "default"; variant?: "outline" | "default" | "ghost"; className?: string }) {
  const buyerBase = useBuyerBase();
  const { t, L } = useI18n();
  const [, nav] = useLocation();
  const utils = trpc.useUtils();
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState(true);
  const repeat = trpc.request.duplicate.useMutation({
    onSuccess: (result) => {
      void utils.request.mine.invalidate();
      setOpen(false);
      nav(`${buyerBase}/requests/${result.id}/edit?publish=1`);
      toast.success(result.invited
        ? L("جهّزنا نسخة جديدة كمسودة ودعونا المزود السابق إليها. راجع التاريخ والتفاصيل ثم انشرها.", "A new draft is ready and the previous provider is invited. Check the dates and details, then publish.")
        : L("جهّزنا نسخة جديدة كمسودة. راجع التاريخ والتفاصيل ثم انشرها.", "A new draft is ready. Check the dates and details, then publish."));
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const label = L("اطلب مرة ثانية", "Request again");
  const icon = repeat.isPending ? <Spinner /> : <RotateCcw className="size-4" aria-hidden />;
  if (!canInvite) return <Button data-testid="repeat-request" size={size} variant={variant} className={className} disabled={repeat.isPending} onClick={() => repeat.mutate({ id })} title={L("ينسخ الطلب إلى مسودة جديدة لتراجعها قبل النشر", "Copies the request into a new draft to review before publishing")}>{icon}{label}</Button>;
  return <>
    <Button data-testid="repeat-request" size={size} variant={variant} className={className} disabled={repeat.isPending} onClick={() => { setInvite(true); setOpen(true); }}>{icon}{label}</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent data-testid="repeat-dialog">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{L("ننسخ الطلب نفسه (البنود والتفاصيل والموقع) إلى مسودة جديدة بموعد عروض بعد 7 أيام. لن يُنشر شيء قبل أن تراجعه.", "We copy the same request (items, details, location) into a new draft with offers due in 7 days. Nothing is published until you review it.")}</DialogDescription>
        </DialogHeader>
        <label className="flex items-start gap-3 rounded-lg border border-border p-3 text-sm">
          <Checkbox data-testid="repeat-invite" checked={invite} onCheckedChange={(v) => setInvite(v === true)} className="mt-0.5" />
          <span><span className="font-medium">{L("ادعُ المزود الذي نفّذ هذا الطلب", "Invite the provider who did this job")}</span><span className="mt-1 block text-xs text-muted-foreground">{L("يصله إشعار بالطلب عند نشره، ويبقى الطلب مفتوحاً لغيره حسب ظهوره.", "They are notified when you publish; the request stays open to others according to its visibility.")}</span></span>
        </label>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>{t("a.cancel")}</Button>
          <Button data-testid="repeat-confirm" disabled={repeat.isPending} onClick={() => repeat.mutate({ id, inviteAwarded: invite })}>{icon}{L("جهّز المسودة", "Prepare draft")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
