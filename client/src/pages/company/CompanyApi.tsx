import { useState } from "react";
import { toast } from "sonner";
import { Copy, KeyRound, Webhook } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Note, Section, Tag } from "@/components/app/ui";

/** Shown once: the new key or signing secret, with a copy button. */
function OnceValue({ value, onDone }: { value: string; onDone: () => void }) {
  const { L } = useI18n();
  return (
    <Note tone="warn" className="mt-3">
      <p className="font-medium">{L("انسخه الآن، فلن يظهر مرة أخرى.", "Copy it now: it will not be shown again.")}</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code dir="ltr" data-testid="once-value" className="break-all rounded bg-muted px-2 py-1 text-xs">{value}</code>
        <Button type="button" size="sm" variant="outline" onClick={() => { void navigator.clipboard?.writeText(value); toast.success(L("نُسخ", "Copied")); }}><Copy className="size-3.5" />{L("نسخ", "Copy")}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>{L("تم", "Done")}</Button>
      </div>
    </Note>
  );
}

/**
 * «ربط الأنظمة»: read-only API keys and webhooks so the company can pull its requests, offers, contracts, projects
 * and invoices into its own purchasing or accounting system. Owners and managers only.
 */
export function CompanyApiSection({ orgId }: { orgId: string }) {
  const { L, t, locale } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.companyApi.overview.useQuery({ orgId });
  const refresh = () => void utils.companyApi.overview.invalidate({ orgId });
  const onError = (e: unknown) => toast.error(errMsg(e as never, t));
  const [keyName, setKeyName] = useState("");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(["quote.new", "award.created", "invoice.issued"]);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const createKey = trpc.companyApi.createKey.useMutation({ onSuccess: (r) => { setNewKey(r.key); setKeyName(""); refresh(); }, onError });
  const revokeKey = trpc.companyApi.revokeKey.useMutation({ onSuccess: () => { toast.success(L("أُلغي المفتاح", "Key revoked")); refresh(); }, onError });
  const createHook = trpc.companyApi.createWebhook.useMutation({ onSuccess: (r) => { setNewSecret(r.secret); setUrl(""); refresh(); }, onError });
  const setHook = trpc.companyApi.setWebhook.useMutation({ onSuccess: refresh, onError });
  const testHook = trpc.companyApi.testWebhook.useMutation({
    onSuccess: (r) => { refresh(); if (r.ok) toast.success(L(`وصل الاختبار (${r.status})`, `Test delivered (${r.status})`)); else toast.error(L(`لم يصل الاختبار (${r.status || "تعذّر الاتصال"})`, `Test not delivered (${r.status || "unreachable"})`)); },
    onError,
  });
  if (!q.data) return null;
  const evLabel = (type: string) => { const e = q.data.events.find((x) => x.type === type); return e ? L(e.ar, e.en) : type; };
  const base = typeof window !== "undefined" ? window.location.origin : "";
  return (
    <Section
      title={L("ربط الأنظمة", "Connect your systems")}
      description={L("اربط نظام المشتريات أو المحاسبة لديك بلبيبد: مفاتيح للقراءة فقط، وإشعارات فورية عند الأحداث المهمة.", "Connect your purchasing or accounting system to LabiBid: read-only keys, and instant notices when important things happen.")}
      className="mt-5"
    >
      <div data-testid="company-api" className="grid gap-6 xl:grid-cols-2">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold"><KeyRound className="size-4" aria-hidden />{L("مفاتيح الربط", "API keys")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{L("كل مفتاح يقرأ بيانات هذه الشركة فقط وبصلاحيات من أنشأه، ولا يستطيع إنشاء أو تعديل أي شيء. يتوقف المفتاح إذا غادر منشئه الشركة أو تغيّر دوره.", "Each key reads this company's data only, with the rights of the person who made it, and cannot create or change anything. It stops if its maker leaves the company or changes role.")}</p>
          <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (keyName.trim().length >= 2) createKey.mutate({ orgId, name: keyName.trim() }); }}>
            <Input value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={80} placeholder={L("اسم المفتاح، مثل: نظام المحاسبة", "Key name, e.g. Accounting system")} aria-label={L("اسم المفتاح", "Key name")} data-testid="api-key-name" />
            <Button type="submit" disabled={createKey.isPending || keyName.trim().length < 2} data-testid="api-key-create">{L("إنشاء", "Create")}</Button>
          </form>
          {newKey && <OnceValue value={newKey} onDone={() => setNewKey(null)} />}
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
            {q.data.keys.length === 0 && <li className="p-3 text-sm text-muted-foreground">{L("لا توجد مفاتيح بعد.", "No keys yet.")}</li>}
            {q.data.keys.map((k) => (
              <li key={k.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">{k.name} <code dir="ltr" className="text-xs text-muted-foreground">{k.prefix}…</code></p>
                  <p className="text-xs text-muted-foreground">{L("أنشأه", "Made by")} {k.createdBy ?? "—"} · {fmtDate(k.createdAt, locale)} · {k.lastUsedAt ? `${L("آخر استخدام", "Last used")} ${fmtDate(k.lastUsedAt, locale, true)}` : L("لم يُستخدم بعد", "Not used yet")}</p>
                </div>
                {k.revokedAt ? <Tag tone="red">{L("ملغى", "Revoked")}</Tag> : <Button size="sm" variant="outline" disabled={revokeKey.isPending} onClick={() => revokeKey.mutate({ orgId, id: k.id })}>{L("إلغاء", "Revoke")}</Button>}
              </li>
            ))}
          </ul>
          <details className="mt-3 text-xs text-muted-foreground">
            <summary className="cursor-pointer font-medium text-foreground">{L("طريقة الاستخدام", "How to use")}</summary>
            <p className="mt-2">{L("أرسل المفتاح في الترويسة Authorization، والنتائج بصيغة JSON، بحد 120 طلباً في الدقيقة لكل مفتاح:", "Send the key in the Authorization header. Results are JSON, up to 120 requests a minute per key:")}</p>
            <pre dir="ltr" className="mt-2 overflow-x-auto rounded bg-muted p-2 text-start">{`curl -H "Authorization: Bearer lbk_…" ${base}/api/v1/requests
GET /api/v1/requests?status=&page=&pageSize=
GET /api/v1/requests/{id}/offers
GET /api/v1/contracts
GET /api/v1/projects
GET /api/v1/invoices`}</pre>
          </details>
        </div>

        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Webhook className="size-4" aria-hidden />{L("إشعارات الربط", "Webhooks")}</h3>
          <p className="mt-1 text-xs text-muted-foreground">{L("نرسل إلى عنوانك (https) رسالة قصيرة موقّعة عند كل حدث تختاره، دون بيانات شخصية: نوع الحدث ورابط السجل والوقت، ثم يقرأ نظامك التفاصيل بالمفتاح.", "We send a short signed message to your https address for each event you choose, with no personal data: the event type, the record link and the time. Your system then reads the details with a key.")}</p>
          <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (url.trim() && events.length) createHook.mutate({ orgId, url: url.trim(), events }); }}>
            <Input dir="ltr" type="url" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={500} placeholder="https://erp.example.com/labibid" aria-label={L("عنوان الاستقبال", "Receiving address")} data-testid="webhook-url" />
            <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <legend className="sr-only">{L("الأحداث", "Events")}</legend>
              {q.data.events.map((e) => (
                <label key={e.type} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={events.includes(e.type)} onChange={(ev) => setEvents((cur) => ev.target.checked ? [...cur, e.type] : cur.filter((x) => x !== e.type))} />
                  {L(e.ar, e.en)}
                </label>
              ))}
            </fieldset>
            <Button type="submit" disabled={createHook.isPending || !url.trim() || !events.length} data-testid="webhook-create">{L("إضافة العنوان", "Add address")}</Button>
          </form>
          {newSecret && <><OnceValue value={newSecret} onDone={() => setNewSecret(null)} /><p className="mt-1 text-xs text-muted-foreground">{L("هذا سرّ التوقيع: تحقّق من الترويسة X-LabiBid-Signature وهي sha256= ثم HMAC-SHA256 للنص «الوقت.المحتوى» حيث الوقت من X-LabiBid-Timestamp.", "This is the signing secret: check the X-LabiBid-Signature header, sha256= followed by HMAC-SHA256 of \"timestamp.body\", with the timestamp from X-LabiBid-Timestamp.")}</p></>}
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
            {q.data.hooks.length === 0 && <li className="p-3 text-sm text-muted-foreground">{L("لا توجد عناوين بعد.", "No addresses yet.")}</li>}
            {q.data.hooks.map((h) => (
              <li key={h.id} className="space-y-1 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code dir="ltr" className="min-w-0 break-all text-xs">{h.url}</code>
                  <Tag tone={h.status === "active" ? "green" : "gold"}>{h.status === "active" ? L("يعمل", "Active") : L("موقوف", "Paused")}</Tag>
                </div>
                <p className="text-xs text-muted-foreground">{(h.events ?? []).map(evLabel).join(L("، ", ", "))}</p>
                <p className="text-xs text-muted-foreground">{h.lastAt ? `${L("آخر إرسال", "Last sent")} ${fmtDate(h.lastAt, locale, true)} · ${h.lastStatus}` : L("لم يُرسل شيء بعد", "Nothing sent yet")}{h.status === "paused" && h.failCount >= 20 ? ` · ${L("أُوقف تلقائياً بعد تكرار الفشل", "Paused automatically after repeated failures")}` : ""}</p>
                <div className="flex gap-2 pt-1">
                  <Button size="sm" variant="outline" disabled={testHook.isPending} onClick={() => testHook.mutate({ orgId, id: h.id })}>{L("إرسال اختبار", "Send test")}</Button>
                  <Button size="sm" variant="ghost" disabled={setHook.isPending} onClick={() => setHook.mutate({ orgId, id: h.id, status: h.status === "active" ? "paused" : "active" })}>{h.status === "active" ? L("إيقاف", "Pause") : L("تشغيل", "Resume")}</Button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Section>
  );
}
