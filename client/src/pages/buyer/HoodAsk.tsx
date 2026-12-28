import { useState } from "react";
import { Link } from "wouter";
import { Building2, Flag, MapPin, MessageSquareText, Send, ShieldCheck, Wand2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { EmptyState, ErrorState, Note, SkeletonRows, Spinner, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtRel } from "@/lib/format";
import { ReportDialog, placeOf, whereQuery, type HoodWhere } from "./HoodMarket";

type Question = { id: string; body: string; status: string; createdAt: Date; mine: boolean; place: { distance: string; km: number | null } | null; answers: Array<{ id: string; body: string; createdAt: Date; mine: boolean; byAsker: boolean }> };

/** «Turn it into a request»: the question opens the smart request page with its text. */
const requestLink = (body: string) => `/request?for=me&card=service&text=${encodeURIComponent(body)}`;

/**
 * «حارتي» › «اسأل جيرانك»: a short question to nearby neighbours («who knows a good satellite technician?»). Answers
 * carry no names; the asker turns the question into a request in one step. Questions close by themselves after 14 days.
 */
export function HoodAsk({ where, ready, dist }: { where: HoodWhere; ready: boolean; dist: (d: string, km: number | null) => string }) {
  const { L } = useI18n();
  const [view, setView] = useState<"near" | "mine">("near");
  const [body, setBody] = useState("");
  const [report, setReport] = useState<{ kind: "question" | "answer"; id: string } | null>(null);
  const utils = trpc.useUtils();
  const near = trpc.hoodAsk.nearby.useQuery(whereQuery(where), { enabled: ready && view === "near" });
  const mine = trpc.hoodAsk.mine.useQuery(undefined, { enabled: view === "mine" });
  const refresh = () => void utils.hoodAsk.invalidate();
  const ask = trpc.hoodAsk.ask.useMutation({ onSuccess: () => { setBody(""); toast.success(L("وصل سؤالك إلى جيرانك القريبين", "Your question reached your nearby neighbours")); refresh(); }, onError: (e) => toast.error(errMsg(e)) });
  const reportM = trpc.hoodAsk.report.useMutation({ onSuccess: (r) => { setReport(null); toast.success(r.hidden ? L("شكراً. أُخفي حتى يراجعه الفريق", "Thank you. It is hidden until the team reviews it") : L("شكراً، أُرسل البلاغ للمراجعة", "Thank you, the report was sent for review")); refresh(); }, onError: (e) => toast.error(errMsg(e)) });
  const list = view === "near" ? near : mine;

  return (
    <div className="space-y-3" data-testid="hood-ask">
      <section className="surface space-y-2 p-4 shadow-xs">
        <label htmlFor="ask-body" className="font-semibold">{L("اسأل جيرانك", "Ask your neighbours")}</label>
        <Textarea id="ask-body" value={body} onChange={(e) => setBody(e.target.value)} rows={2} maxLength={500} disabled={!ready}
          placeholder={L("مثل: مين يعرف فنّي ستلايت ممتاز قريب من هنا؟", "e.g. Does anyone know a good satellite technician nearby?")} data-testid="ask-body" />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">{!ready ? L("اختر منطقتك في الأعلى أولاً.", "Choose your area above first.") : L("يراه جيرانك القريبون فقط، دون اسمك، ويُغلق بعد 14 يوماً.", "Only nearby neighbours see it, without your name; it closes after 14 days.")}</p>
          <Button size="sm" disabled={!ready || body.trim().length < 8 || ask.isPending} onClick={() => ask.mutate({ body: body.trim(), place: placeOf(where) })} data-testid="ask-send">{ask.isPending ? <Spinner /> : <Send className="size-4" aria-hidden />}{L("اسأل", "Ask")}</Button>
        </div>
      </section>

      <div className="flex gap-1" role="group" aria-label={L("العرض", "View")}>
        <Button size="sm" variant={view === "near" ? "default" : "outline"} aria-pressed={view === "near"} onClick={() => setView("near")}>{L("أسئلة الجيران", "Neighbours' questions")}</Button>
        <Button size="sm" variant={view === "mine" ? "default" : "outline"} aria-pressed={view === "mine"} onClick={() => setView("mine")} data-testid="ask-mine">{L("أسئلتي", "My questions")}</Button>
      </div>

      {view === "near" && !ready ? (
        <EmptyState icon={<MapPin className="size-6" aria-hidden />} title={L("أين تسكن؟", "Where do you live?")} hint={L("اختر منطقتك في الأعلى لترى أسئلة جيرانك.", "Choose your area above to see your neighbours' questions.")} />
      ) : list.isLoading ? <SkeletonRows rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data?.length ? (
        <EmptyState icon={<MessageSquareText className="size-6" aria-hidden />} title={view === "near" ? L("لا أسئلة قريبة منك الآن", "No questions near you right now") : L("لم تسأل بعد", "You have not asked yet")} hint={L("اسأل عن فنّي أو مزوّد جرّبه جيرانك، أو عن أي شيء في الحارة.", "Ask about a technician or provider your neighbours tried, or anything in the neighbourhood.")} />
      ) : (
        <ul className="space-y-3" data-testid="ask-list">
          {(list.data as Question[]).map((q) => <QuestionCard key={q.id} q={q} dist={dist} onReport={setReport} onChanged={refresh} />)}
        </ul>
      )}

      <Note><span className="flex items-start gap-1.5"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden />{L("لا تظهر الأسماء ولا الأرقام. لا تكتب رقم هاتف أو رابطاً في سؤالك أو ردك، وأبلغ عن أي إساءة.", "No names or numbers show. Do not write a phone number or link in a question or answer, and report any abuse.")}</span></Note>
      <ReportDialog open={Boolean(report)} pending={reportM.isPending} onClose={() => setReport(null)} onSend={(reason, details) => report && reportM.mutate({ kind: report.kind, id: report.id, reason, details })} />
    </div>
  );
}

function QuestionCard({ q, dist, onReport, onChanged }: { q: Question; dist: (d: string, km: number | null) => string; onReport: (r: { kind: "question" | "answer"; id: string }) => void; onChanged: () => void }) {
  const { L, locale } = useI18n();
  const [reply, setReply] = useState("");
  const answer = trpc.hoodAsk.answer.useMutation({ onSuccess: () => { setReply(""); onChanged(); }, onError: (e) => toast.error(errMsg(e)) });
  const close = trpc.hoodAsk.close.useMutation({ onSuccess: () => { toast.success(L("أُغلق السؤال", "The question is closed")); onChanged(); }, onError: (e) => toast.error(errMsg(e)) });
  const open = q.status === "open";
  return (
    <li className="surface space-y-2 p-4 shadow-xs" data-testid="ask-item">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {q.mine ? <Tag tone="blue">{L("سؤالك", "Your question")}</Tag> : q.place && <Tag tone={q.place.distance === "same" ? "green" : "teal"}>{q.place.distance === "same" ? <Building2 className="size-3.5" aria-hidden /> : <MapPin className="size-3.5" aria-hidden />}{dist(q.place.distance, q.place.km)}</Tag>}
        {!open && <Tag tone="neutral">{L("مغلق", "Closed")}</Tag>}
        <span className="text-muted-foreground">{fmtRel(q.createdAt, locale)}</span>
        {!q.mine && <Button size="icon" variant="ghost" className="ms-auto size-7" onClick={() => onReport({ kind: "question", id: q.id })} aria-label={L("أبلغ عن السؤال", "Report the question")} title={L("أبلغ عن السؤال", "Report the question")}><Flag className="size-3.5" aria-hidden /></Button>}
      </div>
      <p className="font-medium leading-relaxed">{q.body}</p>
      {q.answers.length > 0 && (
        <ul className="space-y-1.5 border-s-2 border-teal/30 ps-3">
          {q.answers.map((a) => (
            <li key={a.id} className="group text-sm" data-testid="ask-answer">
              <span className="me-1.5 text-xs font-semibold text-muted-foreground">{a.mine ? L("أنت", "You") : a.byAsker ? L("صاحب السؤال", "The asker") : L("جار", "A neighbour")}:</span>
              <span>{a.body}</span>
              <span className="ms-1.5 text-xs text-muted-foreground">{fmtRel(a.createdAt, locale)}</span>
              {!a.mine && <button type="button" className="ms-1 inline-flex align-middle text-muted-foreground opacity-60 hover:opacity-100" onClick={() => onReport({ kind: "answer", id: a.id })} aria-label={L("أبلغ عن الرد", "Report the answer")} title={L("أبلغ عن الرد", "Report the answer")}><Flag className="size-3" aria-hidden /></button>}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="flex gap-2">
          <Input value={reply} onChange={(e) => setReply(e.target.value)} maxLength={1000} placeholder={q.mine ? L("أضف توضيحاً…", "Add a detail…") : L("اكتب ردك…", "Write your answer…")} aria-label={L("الرد", "Answer")} onKeyDown={(e) => { if (e.key === "Enter" && reply.trim().length >= 2 && !answer.isPending) answer.mutate({ questionId: q.id, body: reply.trim() }); }} data-testid="ask-reply" />
          <Button size="sm" variant="outline" disabled={reply.trim().length < 2 || answer.isPending} onClick={() => answer.mutate({ questionId: q.id, body: reply.trim() })}>{answer.isPending ? <Spinner /> : <Send className="size-4" aria-hidden />}<span className="sr-only sm:not-sr-only">{L("ردّ", "Reply")}</span></Button>
        </div>
      )}
      {q.mine && (
        <div className="flex flex-wrap gap-2 pt-1">
          <Button asChild size="sm"><Link href={requestLink(q.body)} data-testid="ask-to-request"><Wand2 className="size-4" aria-hidden />{L("حوّله إلى طلب", "Turn it into a request")}</Link></Button>
          {open && <Button size="sm" variant="ghost" disabled={close.isPending} onClick={() => close.mutate({ id: q.id })}><X className="size-4" aria-hidden />{L("أغلق السؤال", "Close the question")}</Button>}
        </div>
      )}
    </li>
  );
}
