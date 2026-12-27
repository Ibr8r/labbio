import { CalendarPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { errMsg, fmtDateTime } from "@/lib/format";
import { trpc } from "@/lib/trpc";

/** «مدّد 3 / 7 / 14 يوماً» in one click: for an open request without offers, or one that closed with none (it re-opens). */
export function ExtendDeadline({ requestId, reopen }: { requestId: string; reopen?: boolean }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const m = trpc.request.extendDeadline.useMutation({
    onSuccess: async (res) => {
      toast.success(res.reopened
        ? L(`أُعيد فتح الطلب حتى ${fmtDateTime(res.quotesDeadline, "ar")}، وأبلغنا المزودين المطابقين.`, `Re-opened until ${fmtDateTime(res.quotesDeadline, "en")}; matching providers were told.`)
        : L(`صار آخر موعد للعروض ${fmtDateTime(res.quotesDeadline, "ar")}.`, `Offers now close ${fmtDateTime(res.quotesDeadline, "en")}.`));
      await Promise.all([utils.request.get.invalidate({ id: requestId }), utils.request.mine.invalidate(), utils.pending.invalidate(), utils.award.recovery.invalidate({ requestId }), utils.quote.compare.invalidate({ requestId })]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="extend-deadline">
      <span className="inline-flex items-center gap-1 text-sm font-medium"><CalendarPlus className="size-4" aria-hidden />{reopen ? L("أعد فتحه لمدة:", "Re-open for:") : L("مدّد الموعد:", "Extend by:")}</span>
      {([3, 7, 14] as const).map((days) => (
        <Button key={days} size="sm" variant="outline" disabled={m.isPending} data-testid={`extend-${days}`} onClick={() => m.mutate({ id: requestId, days })}>
          {L(days === 3 ? "3 أيام" : days === 7 ? "7 أيام" : "14 يوماً", `${days} days`)}
        </Button>
      ))}
    </div>
  );
}
