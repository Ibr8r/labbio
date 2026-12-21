import { useState } from "react";
import { EyeOff, MessageCircleQuestion, Send } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtRel } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorState, Note, Section, SkeletonRows, Tag } from "@/components/app/ui";

/** Open questions waiting for the buyer (for the tab badge). */
export function useOpenQuestionCount(requestId: string, enabled = true) {
  const q = trpc.requestQa.list.useQuery({ requestId }, { enabled, staleTime: 30_000 });
  return q.data?.side === "buyer" ? q.data.items.filter((x) => x.status === "open").length : 0;
}

/** Public questions and answers on a request: the buyer answers once for every bidder; providers ask without being named. */
export function RequestQuestions({ requestId }: { requestId: string }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.requestQa.list.useQuery({ requestId });
  const [draft, setDraft] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const refresh = () => { void utils.requestQa.list.invalidate({ requestId }); void utils.pending.list.invalidate(); };
  const ask = trpc.requestQa.ask.useMutation({ onSuccess: () => { setDraft(""); refresh(); toast.success(L("أُرسل سؤالك. يظهر للجميع مع الجواب، بدون اسمك.", "Question sent. It is shown to everyone with the answer, without your name.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const answer = trpc.requestQa.answer.useMutation({ onSuccess: (r, v) => { setAnswers((s) => ({ ...s, [v.questionId]: "" })); setEditing(null); refresh(); toast.success(L(`نُشر الجواب وأُبلغ ${r.notified} مزوّداً.`, `Answer published; ${r.notified} provider(s) notified.`)); }, onError: (e) => toast.error(errMsg(e, t)) });
  const hide = trpc.requestQa.hide.useMutation({ onSuccess: () => { refresh(); toast.success(L("أُخفي السؤال.", "Question hidden.")); }, onError: (e) => toast.error(errMsg(e, t)) });

  if (q.isLoading) return <SkeletonRows rows={3} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const data = q.data!;
  const buyer = data.side === "buyer";
  const items = buyer ? [...data.items].sort((a, b) => Number(b.status === "open") - Number(a.status === "open")) : data.items;

  return (
    <Section id="questions" title={L("أسئلة وأجوبة عامة", "Public questions and answers")}
      description={buyer
        ? L("أسئلة المزوّدين عن طلبك. جوابك يظهر لكل المتقدمين مع السؤال، ولا يظهر اسم من سأل. للمحادثة الخاصة مع مزوّد واحد استخدم الرسائل.", "Providers' questions about your request. Your answer is shown with the question to every bidder; the asker is never named. Use messages for a private chat with one provider.")
        : L("ما يجيب عنه العميل هنا يراه كل المتقدمين. سؤالك يظهر بدون اسمك. للاستفسار الخاص استخدم المحادثة.", "What the buyer answers here is seen by every bidder. Your question is shown without your name. Use the conversation for a private question.")}>
      <div className="space-y-4" data-testid="request-questions">
        {!buyer && data.side === "provider" && (data.canAsk ? (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (draft.trim().length >= 8) ask.mutate({ requestId, question: draft.trim() }); }}>
            <Textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={1000} rows={3} disabled={ask.isPending} data-testid="qa-ask-input"
              placeholder={L("مثال: هل المطلوب يشمل إزالة الوحدات القديمة؟", "e.g. Does the job include removing the old units?")} aria-label={L("سؤالك", "Your question")} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">{L("بدون أرقام أو بريد أو اسم شركتك.", "No phone, email or company name.")}</p>
              <Button type="submit" size="sm" disabled={ask.isPending || draft.trim().length < 8} data-testid="qa-ask"><Send className="size-4" aria-hidden />{L("إرسال السؤال", "Send question")}</Button>
            </div>
          </form>
        ) : data.open ? <Note>{L("وصلت للحد الأقصى من الأسئلة المنتظرة، أو حسابك بحاجة للتوثيق.", "You reached the limit of waiting questions, or your account needs verification.")}</Note>
          : <Note>{L("أُغلق باب الأسئلة مع موعد العروض.", "Questions closed with the offers deadline.")}</Note>)}

        {!items.length ? (
          <EmptyState icon={<MessageCircleQuestion className="size-6" aria-hidden />} title={L("لا أسئلة بعد", "No questions yet")}
            hint={buyer ? L("عندما يسأل مزوّد عن طلبك يصلك إشعار ويظهر السؤال هنا.", "When a provider asks about your request you are notified and the question shows here.") : L("كن أول من يسأل إن كان شيء غير واضح في الطلب.", "Be the first to ask if something in the request is unclear.")} />
        ) : (
          <ol className="divide-y divide-border rounded-xl border border-border">
            {items.map((it) => (
              <li key={it.id} className="space-y-2 p-4" data-testid="qa-item" data-status={it.status}>
                <div className="flex flex-wrap items-center gap-2">
                  <MessageCircleQuestion className="size-4 text-teal" aria-hidden />
                  {it.status === "open" && <Tag tone="amber">{buyer ? L("بانتظار جوابك", "Awaiting your answer") : L("بانتظار جواب العميل", "Awaiting the buyer")}</Tag>}
                  {it.status === "hidden" && <Tag>{buyer ? L("مخفي", "Hidden") : L("لم يُجب عنه علناً", "Not answered publicly")}</Tag>}
                  {it.mine && <Tag tone="teal">{L("سؤالك", "Your question")}</Tag>}
                  <span className="text-xs text-muted-foreground">{fmtRel(it.createdAt, locale)}</span>
                </div>
                <p className="whitespace-pre-line break-words font-medium">{it.question}</p>
                {it.answer && editing !== it.id && <div className="rounded-lg bg-muted/40 p-3 text-sm"><p className="mb-1 text-xs font-medium text-muted-foreground">{L("جواب العميل", "Buyer's answer")}</p><p className="whitespace-pre-line break-words" data-testid="qa-answer">{it.answer}</p></div>}
                {buyer && data.canAnswer && data.open && (it.status !== "answered" || editing === it.id) && (
                  <div className="space-y-2">
                    <Textarea value={answers[it.id] ?? (editing === it.id ? it.answer ?? "" : "")} onChange={(e) => setAnswers((s) => ({ ...s, [it.id]: e.target.value }))} maxLength={2000} rows={3} disabled={answer.isPending} data-testid="qa-answer-input" aria-label={L("جوابك", "Your answer")} />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" disabled={answer.isPending || (answers[it.id] ?? "").trim().length < 2} onClick={() => answer.mutate({ questionId: it.id, answer: (answers[it.id] ?? "").trim() })} data-testid="qa-answer-send"><Send className="size-4" aria-hidden />{L("نشر الجواب للجميع", "Publish answer to all")}</Button>
                      {it.status === "open" && <Button size="sm" variant="ghost" disabled={hide.isPending} onClick={() => hide.mutate({ questionId: it.id })}><EyeOff className="size-4" aria-hidden />{L("إخفاء", "Hide")}</Button>}
                      {editing === it.id && <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>{t("a.cancel")}</Button>}
                    </div>
                  </div>
                )}
                {buyer && data.canAnswer && data.open && it.status === "answered" && editing !== it.id && <Button size="sm" variant="link" className="px-0" onClick={() => { setEditing(it.id); setAnswers((s) => ({ ...s, [it.id]: it.answer ?? "" })); }}>{L("تعديل الجواب", "Edit answer")}</Button>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </Section>
  );
}
