import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Bot, MessageSquarePlus, Sparkles } from "lucide-react";
import type { Message } from "@/components/AIChatBox";
import { EmptyState, Note, PageHeader, PageSkeleton, Section } from "@/components/app/ui";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";

const AIChatBox = lazy(() =>
  import("@/components/AIChatBox").then(({ AIChatBox: ChatBox }) => ({ default: ChatBox })),
);

export default function Assistant({ mode = "buyer" }: { mode?: "buyer" | "provider" | "company" }) {
  const { L } = useI18n();
  const [conversationId, setConversationId] = useState<string | null>(null);
  const bootstrapped = useRef(false);
  // the feature flag decides first: when the assistant is off nothing else is requested
  const status = trpc.ai.status.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const on = status.data?.assistant === true;
  const list = trpc.ai.conversationList.useQuery({ status: "active", page: 1, pageSize: 20 }, { enabled: on });
  const create = trpc.ai.conversationCreate.useMutation({ onSuccess: (data) => { setConversationId(data.id); void list.refetch(); } });
  const detail = trpc.ai.conversationGet.useQuery({ conversationId: conversationId ?? "" }, { enabled: Boolean(conversationId) });
  const send = trpc.ai.conversationSend.useMutation({ onSuccess: async () => { await detail.refetch(); await list.refetch(); } });

  useEffect(() => {
    if (!on || bootstrapped.current || list.isLoading || create.isPending || conversationId) return;
    bootstrapped.current = true;
    const existing = list.data?.items.find((item) => item.mode === mode);
    if (existing) setConversationId(existing.id);
    else create.mutate({ mode });
  }, [on, conversationId, create, list.data?.items, list.isLoading, create.isPending, mode]);

  const messages: Message[] = (detail.data?.messages ?? []).map((message) => ({ role: message.role, content: message.content }));
  const error = list.error ?? create.error ?? detail.error ?? send.error;

  if (status.isLoading) return <PageSkeleton />;
  if (!on) return <>
    <PageHeader title={L("مساعد labbio AI", "labbio AI assistant")} />
    <EmptyState icon={<Bot className="size-7" aria-hidden />} title={L("المساعد غير مفعّل حالياً", "The assistant is not enabled right now")} hint={status.error ? L("تعذر التحقق من حالة الميزة. حاول لاحقاً.", "Could not check the feature status. Try again later.") : L("تُفعَّل هذه الميزة من إعدادات المنصة عند ربط مزود ذكاء اصطناعي. باقي المنصة يعمل بشكل طبيعي دونها.", "This feature is turned on in platform settings once an AI provider is connected. The rest of the platform works normally without it.")} />
  </>;
  return (
    <>
      <PageHeader
        title={L("مساعد labbio AI", "labbio AI assistant")}
        subtitle={L("محادثة محفوظة تساعدك على تجهيز الطلبات والعروض وملخصات العمل دون تنفيذ أي قرار نيابةً عنك.", "A saved conversation that helps prepare requests, quotations and work summaries without taking decisions on your behalf.")}
        badge={<span className="inline-flex items-center gap-1.5 rounded-full bg-teal/10 px-3 py-1 text-xs font-semibold text-teal"><Sparkles className="size-3.5" />AI</span>}
        actions={<Button variant="outline" onClick={() => { setConversationId(null); bootstrapped.current = false; }} disabled={create.isPending}><MessageSquarePlus className="size-4" />{L("محادثة جديدة", "New conversation")}</Button>}
      />
      <Note tone="info" className="mb-4">{L("لا تشارك كلمات المرور أو وثائق الهوية أو بيانات الدفع. راجع اقتراحات الذكاء الاصطناعي قبل استخدامها؛ لا ينشر المساعد طلباً ولا يرسل عرضاً ولا ينفذ إجراءً مالياً.", "Do not share passwords, identity documents or payment details. Review AI suggestions before using them; the assistant does not publish requests, send quotations or perform financial actions.")}</Note>
      {error ? <Note tone="warn" className="mb-4">{L("المساعد غير متاح حالياً أو لم يتم تفعيل الميزة لهذا الحساب.", "The assistant is currently unavailable or is not enabled for this account.")}</Note> : null}
      <Section title={L(mode === "provider" ? "مساعد تجهيز العرض" : mode === "company" ? "مساعد الشركة" : "مساعد المشتري", mode === "provider" ? "Quotation preparation assistant" : mode === "company" ? "Company assistant" : "Buyer assistant")}>
        <Suspense fallback={<div className="flex h-[min(680px,calc(100vh-300px))] items-center justify-center rounded-lg border bg-card"><span className="text-sm text-muted-foreground">{L("جارٍ تحميل المساعد…", "Loading assistant…")}</span></div>}>
          <AIChatBox
            messages={messages}
            onSendMessage={(content) => { if (conversationId) send.mutate({ conversationId, content }); }}
            isLoading={create.isPending || detail.isLoading || send.isPending}
            placeholder={L("اكتب رسالتك هنا…", "Type your message…")}
            emptyStateMessage={L("ابدأ بوصف ما تحتاج إليه", "Describe what you need to get started")}
            suggestedPrompts={mode === "provider" ? [L("ساعدني في تحسين وصف عرضي دون إضافة معلومات جديدة", "Improve my quotation description without adding new facts")] : mode === "company" ? [L("لخص خطوات إعداد طلب شراء داخلي دون تنفيذ أي موافقة", "Summarize internal purchase-request steps without taking approval action")] : [L("ساعدني في صياغة طلب خدمة واضح", "Help me write a clear service request") ]}
            height="min(680px, calc(100vh - 300px))"
          />
        </Suspense>
      </Section>
      <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground"><Bot className="size-3.5" />{L("يتم حفظ المحادثة لحسابك فقط وفق صلاحيات المنصة.", "The conversation is saved to your account and protected by platform permissions.")}</p>
    </>
  );
}
