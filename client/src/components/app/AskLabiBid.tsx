import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { toast } from "sonner";
import { ArrowUpRight, Headset, Loader2, MessageCircleQuestion, RotateCcw, Send, Sparkles, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import type { Workspace } from "@/lib/me";
import { cn } from "@/lib/utils";
import { errMsg } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { useCurrentAccount } from "./HeaderMenus";
import type { AskAnswer } from "@shared/ask";

type Msg = { id: string; role: "user" | "assistant"; text: string | null; answer: AskAnswer | null; feedback: "up" | "down" | null };

const BASE: Record<Exclude<Workspace, "admin">, string> = { buyer: "/app", company: "/company", provider: "/provider", supplier: "/supplier" };

/** Quick questions per side of the account. */
function suggestions(L: (ar: string, en: string) => string, provider: boolean) {
  return provider
    ? [L("ما الذي بانتظاري؟", "What is waiting for me?"), L("ما حالة عروضي؟", "How are my offers doing?"), L("هل توجد فرص جديدة؟", "Any new opportunities?"), L("ما الفواتير غير المدفوعة؟", "Which invoices are unpaid?"), L("ماذا تستطيع أن تفعل؟", "What can you do?")]
    : [L("ما الذي حدث لطلبي؟", "What happened to my request?"), L("ما الذي بانتظاري؟", "What is waiting for me?"), L("هل وصلتني عروض؟", "Have I got offers?"), L("أين وصل تنفيذ مشروعي؟", "How is my project going?"), L("ماذا تستطيع أن تفعل؟", "What can you do?")];
}

/**
 * «اسأل لبيبد»: the assistant button at the bottom of every dashboard.
 * It answers for the account in use only (the server checks the account), links to the page where the person decides,
 * and never acts by itself.
 */
export function AskLabiBid({ ws }: { ws: Workspace }) {
  const { L, locale } = useI18n();
  const [location, nav] = useLocation();
  const acc = useCurrentAccount(ws);
  const key = acc && acc.key !== "admin" ? acc.key : undefined;
  const status = trpc.ask.status.useQuery(undefined, { staleTime: 5 * 60_000 });
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const history = trpc.ask.history.useQuery({ account: key! }, { enabled: open && Boolean(key) });
  const utils = trpc.useUtils();
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const msgs: Msg[] = (history.data?.messages ?? []) as Msg[];

  useEffect(() => { if (open) { endRef.current?.scrollIntoView({ block: "end" }); inputRef.current?.focus(); } }, [open, msgs.length]);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  const send = trpc.ask.send.useMutation({
    onSuccess: (r, v) => utils.ask.history.setData({ account: v.account }, (d) => ({ messages: [...(d?.messages ?? []), { id: r.questionId, role: "user" as const, text: v.text, answer: null, feedback: null, at: new Date() }, { id: r.id, role: "assistant" as const, text: null, answer: r.answer, feedback: null, at: new Date() }] })),
    onError: (e) => toast.error(errMsg(e)),
  });
  const rate = trpc.ask.feedback.useMutation({ onError: (e) => toast.error(errMsg(e)) });
  const clear = trpc.ask.clear.useMutation({ onSuccess: () => void utils.ask.history.invalidate() });
  const ticket = trpc.support.create.useMutation({
    onSuccess: (r) => { toast.success(L("أرسلنا المحادثة إلى فريق الدعم", "We sent the conversation to the support team")); setOpen(false); nav(`${BASE[ws as Exclude<Workspace, "admin">]}/support/${r.id}`); },
    onError: (e) => toast.error(errMsg(e)),
  });

  // the full label shows on the dashboard home only; on every other page the button is its icon, in the
  // margin the shell keeps free at the bottom (AppShell main padding), so it never covers a table row or a button
  const compact = !/^\/(app|company|provider|supplier)\/?$/.test(location);
  // and on every page it steps aside while the page scrolls, so it never sits on what is being read.
  // U2: reading down a list it stays aside; it comes back when the reader scrolls up, or at the top or the end of
  // the page (where the shell keeps its space free)
  const [scrolling, setScrolling] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    let lastY = window.scrollY;
    const on = () => {
      const y = window.scrollY;
      const down = y > lastY + 2;
      lastY = y;
      const atEdge = y < 80 || window.innerHeight + y >= document.documentElement.scrollHeight - 120;
      setScrolling(true);
      clearTimeout(t);
      if (!down || atEdge) t = setTimeout(() => setScrolling(false), atEdge ? 300 : 900);
    };
    window.addEventListener("scroll", on, { passive: true });
    return () => { window.removeEventListener("scroll", on); clearTimeout(t); };
  }, []);
  if (ws === "admin" || !key || !status.data?.enabled) return null;
  const provider = ws === "provider" || ws === "supplier";

  const ask = (q: string) => {
    const v = q.trim();
    if (!v || send.isPending) return;
    setText("");
    send.mutate({ account: key, text: v });
  };
  const setFeedback = (m: Msg, value: "up" | "down") => {
    const next = m.feedback === value ? null : value;
    utils.ask.history.setData({ account: key }, (d) => d && { messages: d.messages.map((x) => (x.id === m.id ? { ...x, feedback: next } : x)) });
    rate.mutate({ messageId: m.id, value: next });
  };
  const toSupport = () => {
    const lines = msgs.slice(-12).map((m) => (m.role === "user" ? `${L("سؤالي", "Me")}: ${m.text}` : `${L("اسأل لبيبد", "Ask LabiBid")}: ${locale === "ar" ? m.answer?.ar : m.answer?.en}`));
    const lastQ = [...msgs].reverse().find((m) => m.role === "user")?.text ?? L("سؤال من «اسأل لبيبد»", "A question from «Ask LabiBid»");
    const message = `${L("محادثة من «اسأل لبيبد»", "Conversation from «Ask LabiBid»")}:\n\n${lines.join("\n") || lastQ}`;
    ticket.mutate({ subject: lastQ.slice(0, 120).padEnd(3, "."), message: message.length < 10 ? `${message} ………` : message.slice(0, 3900), category: "assistant", priority: "normal" });
  };

  return (
    <>
      {!open && (
        <button type="button" data-testid="ask-open" onClick={() => setOpen(true)} title={L("اسأل لبيبد", "Ask LabiBid")}
          className={cn("fixed bottom-20 end-4 z-30 flex items-center gap-2 rounded-full bg-primary text-sm font-semibold text-primary-foreground shadow-lg transition hover:opacity-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:bottom-6 lg:end-6", compact ? "p-3 lg:end-4" : "px-4 py-3", scrolling && "pointer-events-none translate-y-2 opacity-0")}>
          <MessageCircleQuestion className="size-5" aria-hidden />
          <span className={compact ? "sr-only" : "hidden sm:inline"}>{L("اسأل لبيبد", "Ask LabiBid")}</span>
          {!compact && <span className="sr-only sm:hidden">{L("اسأل لبيبد", "Ask LabiBid")}</span>}
        </button>
      )}
      {open && (
        <section role="dialog" aria-label={L("اسأل لبيبد", "Ask LabiBid")} data-testid="ask-panel"
          className="fixed inset-x-0 bottom-0 z-40 flex h-[85dvh] flex-col overflow-hidden rounded-t-2xl border border-border bg-card shadow-2xl sm:inset-x-auto sm:bottom-6 sm:end-6 sm:h-[600px] sm:max-h-[calc(100dvh-3rem)] sm:w-[400px] sm:rounded-2xl">
          <header className="flex items-center gap-3 border-b border-border px-4 py-3">
            <span className="grid size-9 place-items-center rounded-full bg-primary/10 text-primary"><Sparkles className="size-5" aria-hidden /></span>
            <div className="min-w-0 flex-1">
              <h2 className="font-semibold leading-tight">{L("اسأل لبيبد", "Ask LabiBid")}</h2>
              <p className="truncate text-xs text-muted-foreground">{acc?.title ? L(`يجيب عن حساب: ${acc.title}`, `Answers for: ${acc.title}`) : L("يجيب عن الحساب الحالي", "Answers for this account")}</p>
            </div>
            {msgs.length > 0 && (
              <Button variant="ghost" size="icon" className="size-8" onClick={() => clear.mutate({ account: key })} title={L("محادثة جديدة", "New conversation")} aria-label={L("محادثة جديدة", "New conversation")} data-testid="ask-clear">
                <RotateCcw className="size-4" aria-hidden />
              </Button>
            )}
            <Button variant="ghost" size="icon" className="size-8" onClick={() => setOpen(false)} aria-label={L("إغلاق", "Close")} data-testid="ask-close"><X className="size-4" aria-hidden /></Button>
          </header>

          <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4" aria-live="polite">
            {!msgs.length && !history.isLoading && (
              <div className="space-y-3" data-testid="ask-welcome">
                <p className="rounded-2xl bg-muted px-3 py-2.5 text-sm leading-relaxed">
                  {L("أهلاً بك! اسألني عن طلباتك وعروضك وعقودك وما ينتظرك في هذا الحساب، أو عن طريقة استخدام المنصة.", "Hello! Ask me about your requests, offers, contracts and what is waiting for you in this account, or how to use the platform.")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {suggestions(L, provider).map((s) => (
                    <button key={s} type="button" onClick={() => ask(s)} className="rounded-full border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted" data-testid="ask-suggestion">{s}</button>
                  ))}
                </div>
              </div>
            )}
            {history.isLoading && <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" aria-hidden />}
            {msgs.map((m, idx) => m.role === "user" ? (
              <p key={m.id} className="ms-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl bg-primary px-3 py-2 text-sm text-primary-foreground" data-testid="ask-q">{m.text}</p>
            ) : m.answer && (
              <div key={m.id} className="max-w-[92%] space-y-2" data-testid="ask-a">
                <p className="whitespace-pre-wrap rounded-2xl bg-muted px-3 py-2.5 text-sm leading-relaxed">{locale === "ar" ? m.answer.ar : m.answer.en}</p>
                {m.answer.items.length > 0 && (
                  <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                    {m.answer.items.map((i) => (
                      <li key={i.href + i.title}>
                        <Link href={i.href} onClick={() => setOpen(false)} className="flex items-center gap-2 px-3 py-2 text-sm hover:bg-muted" data-testid="ask-item">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{i.title}</span>
                            <span className="block truncate text-xs text-muted-foreground">{i.ref ? <bdi className="num">{i.ref}</bdi> : null}{i.ref ? " · " : ""}{locale === "ar" ? i.subAr : i.subEn}</span>
                          </span>
                          <ArrowUpRight className="size-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {/* quick answers to the assistant's question (only on its latest message) */}
                {m.answer.chips && m.answer.chips.length > 0 && idx === msgs.length - 1 && !send.isPending && (
                  <div className="flex flex-wrap gap-1.5" data-testid="ask-chips">
                    {m.answer.chips.map((c) => (
                      <button key={c.value} type="button" onClick={() => ask(locale === "ar" ? c.labelAr : c.labelEn)} className={cn("rounded-full border px-3 py-1 text-xs font-medium hover:bg-muted", c.value === "skip" || c.value === "cancel" ? "border-dashed border-border text-muted-foreground" : "border-teal/40 text-foreground")} data-testid="ask-chip">{locale === "ar" ? c.labelAr : c.labelEn}</button>
                    ))}
                  </div>
                )}
                {m.answer.actions.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {m.answer.actions.map((x, n) => x.kind === "support" ? (
                      <Button key={n} size="sm" variant="outline" className="gap-1.5" onClick={toSupport} disabled={ticket.isPending} data-testid="ask-support"><Headset className="size-4" aria-hidden />{L("أرسل للدعم", "Send to support")}</Button>
                    ) : (
                      <Button key={n} size="sm" variant="outline" asChild><Link href={x.href} onClick={() => setOpen(false)}>{locale === "ar" ? x.labelAr : x.labelEn}</Link></Button>
                    ))}
                  </div>
                )}
                <div className="flex items-center gap-1 text-muted-foreground">
                  <span className="text-[11px]">{L("هل أفادك الجواب؟", "Was this helpful?")}</span>
                  <button type="button" onClick={() => setFeedback(m, "up")} className={cn("grid size-8 place-items-center rounded hover:bg-muted", m.feedback === "up" && "text-emerald-600")} aria-pressed={m.feedback === "up"} aria-label={L("مفيد", "Helpful")} data-testid="ask-up"><ThumbsUp className="size-3.5" aria-hidden /></button>
                  <button type="button" onClick={() => setFeedback(m, "down")} className={cn("grid size-8 place-items-center rounded hover:bg-muted", m.feedback === "down" && "text-red-600")} aria-pressed={m.feedback === "down"} aria-label={L("غير مفيد", "Not helpful")} data-testid="ask-down"><ThumbsDown className="size-3.5" aria-hidden /></button>
                </div>
              </div>
            ))}
            {send.isPending && send.variables && <p className="ms-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl bg-primary px-3 py-2 text-sm text-primary-foreground opacity-70">{send.variables.text}</p>}
            {send.isPending && <p className="flex w-fit items-center gap-2 rounded-2xl bg-muted px-3 py-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />{L("لحظة…", "One moment…")}</p>}
            <div ref={endRef} />
          </div>

          <form className="border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); ask(text); }}>
            <div className="flex items-center gap-2">
              <input ref={inputRef} value={text} onChange={(e) => setText(e.target.value)} maxLength={500} data-testid="ask-input"
                placeholder={L("اكتب سؤالك…", "Type your question…")} aria-label={L("سؤالك", "Your question")}
                className="h-10 min-w-0 flex-1 rounded-full border border-input bg-background px-4 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              <Button type="submit" size="icon" className="size-10 shrink-0 rounded-full" disabled={!text.trim() || send.isPending} aria-label={L("إرسال", "Send")} data-testid="ask-send"><Send className="size-4 rtl:-scale-x-100" aria-hidden /></Button>
            </div>
            <p className="mt-2 text-center text-[11px] text-muted-foreground">{L("يجيب من بيانات حسابك ولا ينفّذ أي إجراء. لا تشارك كلمات المرور أو بيانات الدفع.", "Answers from your account's data and takes no action. Never share passwords or payment details.")}</p>
          </form>
        </section>
      )}
    </>
  );
}
