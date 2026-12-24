import { useState } from "react";
import { toast } from "sonner";
import { Heart, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

/**
 * «رأيك في لبيبد»: one 0–10 question in the dashboard, shown only to people who have used the platform, at most
 * once every 90 days. «Later» hides it for 14 days.
 */
export function SatisfactionPrompt({ accountKind }: { accountKind: "buyer" | "company" | "provider" | "supplier" }) {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const due = trpc.satisfaction.due.useQuery(undefined, { staleTime: 10 * 60_000 });
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState(false);
  const answer = trpc.satisfaction.answer.useMutation({
    onSuccess: () => { setDone(true); void utils.satisfaction.due.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const later = trpc.satisfaction.later.useMutation({ onSuccess: () => void utils.satisfaction.due.invalidate() });
  if (done) return <p className="surface p-4 text-sm" role="status" data-testid="satisfaction-thanks">{L("شكراً لك! رأيك يساعدنا على تحسين لبيبد.", "Thank you! Your opinion helps us improve LabiBid.")}</p>;
  if (!due.data?.due) return null;
  return (
    <section className="surface p-4" data-testid="satisfaction" aria-labelledby="satisfaction-q">
      <div className="flex items-start justify-between gap-3">
        <p id="satisfaction-q" className="flex items-center gap-2 text-sm font-semibold"><Heart className="size-4 text-rose-500" aria-hidden />{L("ما مدى احتمال أن تنصح صديقاً بلبيبد؟", "How likely are you to recommend LabiBid to a friend?")}</p>
        <Button size="icon" variant="ghost" className="size-7" aria-label={L("لاحقاً", "Later")} disabled={later.isPending} onClick={() => later.mutate({ accountKind })} data-testid="satisfaction-later"><X className="size-4" /></Button>
      </div>
      <div role="radiogroup" aria-labelledby="satisfaction-q" className="mt-3 flex flex-wrap gap-1" dir="ltr">
        {Array.from({ length: 11 }, (_, i) => (
          <button key={i} type="button" role="radio" aria-checked={score === i} data-testid={`satisfaction-${i}`} onClick={() => setScore(i)}
            className={cn("size-9 rounded-lg border text-sm transition", score === i ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted")}>{i}</button>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground" dir="ltr"><span>{L("غير محتمل", "Not likely")}</span><span>{L("محتمل جداً", "Very likely")}</span></div>
      {score !== null && (
        <div className="mt-3 space-y-2">
          <Textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={1000} rows={2} placeholder={score >= 9 ? L("ما أكثر ما أعجبك؟ (اختياري)", "What did you like most? (optional)") : L("ما الذي نحسّنه أولاً؟ (اختياري)", "What should we improve first? (optional)")} aria-label={L("تعليقك", "Your comment")} data-testid="satisfaction-comment" />
          <div className="flex gap-2">
            <Button size="sm" disabled={answer.isPending} onClick={() => answer.mutate({ score, comment: comment.trim() || undefined, accountKind })} data-testid="satisfaction-send">{L("إرسال", "Send")}</Button>
            <Button size="sm" variant="ghost" disabled={later.isPending} onClick={() => later.mutate({ accountKind })}>{L("لاحقاً", "Later")}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{L("يصل رأيك لفريق لبيبد دون اسمك.", "Your opinion reaches the LabiBid team without your name.")}</p>
        </div>
      )}
    </section>
  );
}
