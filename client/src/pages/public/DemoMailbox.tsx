import { useEffect, useState } from "react";
import { Link } from "wouter";
import { Inbox, RefreshCw } from "lucide-react";
import { useI18n } from "@/i18n";
import { Button } from "@/components/ui/button";
import { EmptyState, Note, PageHeader } from "@/components/app/ui";

type Message = { id: number; at: string; to: string; subject: string; text: string };

/**
 * Demo only: the messages this demo would have emailed (sign-in codes), kept on the server instead of being sent.
 * Lets anyone try the real email-code sign-in on the demo without SMTP and without mailing a real person.
 */
export default function DemoMailbox() {
  const { L } = useI18n();
  const [state, setState] = useState<"loading" | "off" | "ok">("loading");
  const [messages, setMessages] = useState<Message[]>([]);
  const load = async () => {
    const r = await fetch("/api/dev/mailbox", { credentials: "include", cache: "no-store" }).catch(() => null);
    if (!r || !r.ok) { setState("off"); return; }
    const body = (await r.json()) as { messages: Message[] };
    setMessages(body.messages); setState("ok");
  };
  useEffect(() => { void load(); const id = setInterval(() => void load(), 5000); return () => clearInterval(id); }, []);
  const codeOf = (m: Message) => m.text.match(/\b\d{6}\b/)?.[0];
  return (
    <div className="container max-w-3xl py-10">
      <PageHeader title={L("صندوق بريد النسخة التجريبية", "Demo mailbox")} subtitle={L("رسائل الدخول التي كانت ستُرسل بالبريد تبقى هنا في النسخة التجريبية فقط، ولا تُرسل لأي شخص.", "On the demo only, sign-in emails stay here instead of being sent to anyone.")}
        actions={<Button variant="outline" size="sm" onClick={() => void load()}><RefreshCw className="size-4" aria-hidden />{L("تحديث", "Refresh")}</Button>} />
      {state === "off" ? <EmptyState icon={<Inbox className="size-6" />} title={L("صندوق البريد غير متاح هنا", "The mailbox is not available here")} hint={L("يعمل في النسخة التجريبية فقط. في الموقع الفعلي تصل الرموز إلى بريد صاحب الحساب.", "It only works on the demo. On the real site, codes go to the account holder's email.")} />
        : state === "loading" ? null
        : messages.length === 0 ? <EmptyState icon={<Inbox className="size-6" />} title={L("لا رسائل بعد", "No messages yet")} hint={L("اطلب رمز دخول من صفحة تسجيل الدخول ثم ارجع هنا.", "Ask for a sign-in code on the sign-in page, then come back here.")} />
        : <ul className="space-y-3" data-testid="demo-mailbox">
            {messages.map((m) => (
              <li key={m.id} className="surface p-4" data-testid="demo-mail">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-semibold" dir="ltr">{m.to}</p>
                  <time className="text-xs text-muted-foreground" dateTime={m.at}>{new Date(m.at).toLocaleTimeString()}</time>
                </div>
                <p className="mt-1 text-sm">{m.subject}</p>
                {codeOf(m) && <p className="mt-2 font-mono text-2xl font-bold tracking-[0.3em]" dir="ltr" data-testid="demo-mail-code">{codeOf(m)}</p>}
              </li>
            ))}
          </ul>}
      <Note className="mt-6" tone="info">{L("للتجربة: افتح «تسجيل الدخول»، اكتب بريد أحد الحسابات التجريبية، وانسخ الرمز من هنا.", "To try it: open Sign in, enter a demo account's email, and copy the code from here.")} <Link href="/login" className="font-semibold text-teal hover:underline">{L("تسجيل الدخول", "Sign in")}</Link></Note>
    </div>
  );
}
