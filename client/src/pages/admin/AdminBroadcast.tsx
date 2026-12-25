import { useEffect, useState } from "react";
import { Bell, CalendarClock, Megaphone, Save, Send, Users, X } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtNum, fromLocalInput, toLocalInput } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable, type Column } from "@/components/app/DataTable";
import { ConfirmDialog, ErrorState, Field, Note, Num, PageHeader, Section, SimpleSelect, Spinner, Tag } from "@/components/app/ui";
import { CapGate, compactTime } from "./_shared";

const SEGMENTS = ["all_active", "buyers", "providers_all", "providers_verified", "providers_unverified", "suppliers"] as const;
type Segment = (typeof SEGMENTS)[number];

const QUICK_LINKS = [
  { value: "", ar: "بدون رابط", en: "No link" },
  { value: "/provider/verification", ar: "صفحة توثيق المزود", en: "Provider verification" },
  { value: "/provider/opportunities", ar: "الفرص المتاحة للمزود", en: "Provider opportunities" },
  { value: "/supplier/opportunities", ar: "الفرص التجارية للمورد", en: "Supplier opportunities" },
  { value: "/request", ar: "إنشاء طلب جديد", en: "Create new request" },
  { value: "/categories", ar: "تصفح التصنيفات", en: "Browse categories" },
];

function BroadcastContent() {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();

  /* ---------------- broadcast form state ---------------- */
  const [segment, setSegment] = useState<Segment>("all_active");
  const [emirateCode, setEmirateCode] = useState("");
  const [priority, setPriority] = useState<"normal" | "high">("normal");
  const [titleAr, setTitleAr] = useState("");
  const [titleEn, setTitleEn] = useState("");
  const [bodyAr, setBodyAr] = useState("");
  const [bodyEn, setBodyEn] = useState("");
  const [link, setLink] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sendAt, setSendAt] = useState("");

  /* ---------------- banner form state ---------------- */
  const [annEnabled, setAnnEnabled] = useState(false);
  const [annTone, setAnnTone] = useState<"teal" | "info" | "warn">("teal");
  const [annMsgAr, setAnnMsgAr] = useState("");
  const [annMsgEn, setAnnMsgEn] = useState("");
  const [annLink, setAnnLink] = useState("");
  const [annLinkAr, setAnnLinkAr] = useState("");
  const [annLinkEn, setAnnLinkEn] = useState("");
  const [annExpires, setAnnExpires] = useState("");
  const [annLoaded, setAnnLoaded] = useState(false);

  const regionsQ = trpc.catalog.regions.useQuery();
  const previewQ = trpc.admin.broadcastPreview.useQuery({ segment, ...(emirateCode ? { emirateCode } : {}) });
  const historyQ = trpc.admin.broadcastHistory.useQuery();
  const annQ = trpc.admin.getAnnouncement.useQuery();

  useEffect(() => {
    if (annLoaded || annQ.isLoading) return;
    setAnnLoaded(true);
    const a = annQ.data;
    if (!a) return;
    setAnnEnabled(Boolean(a.enabled));
    setAnnTone(a.tone ?? "teal");
    setAnnMsgAr(a.messageAr ?? "");
    setAnnMsgEn(a.messageEn ?? "");
    setAnnLink(a.link ?? "");
    setAnnLinkAr(a.linkLabelAr ?? "");
    setAnnLinkEn(a.linkLabelEn ?? "");
    setAnnExpires(toLocalInput(a.expiresAt));
  }, [annLoaded, annQ.isLoading, annQ.data]);

  const sendMut = trpc.admin.sendBroadcast.useMutation({
    onSuccess: async (res) => {
      toast.success(L(`تم إرسال الإشعار بنجاح إلى ${res.recipientCount} مستخدم.`, `Broadcast delivered to ${res.recipientCount} users.`));
      setConfirmOpen(false);
      setTitleAr("");
      setTitleEn("");
      setBodyAr("");
      setBodyEn("");
      setLink("");
      await Promise.all([utils.admin.broadcastHistory.invalidate(), utils.admin.audit.invalidate(), utils.notification.list.invalidate()]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const scheduleMut = trpc.adminTools.scheduleBroadcast.useMutation({
    onSuccess: async () => {
      toast.success(L("تمت جدولة الرسالة، وستُرسل في موعدها.", "Broadcast scheduled; it goes out at the chosen time."));
      setTitleAr(""); setTitleEn(""); setBodyAr(""); setBodyEn(""); setLink(""); setSendAt("");
      await utils.adminTools.scheduledBroadcasts.invalidate();
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const saveAnnMut = trpc.admin.saveAnnouncement.useMutation({
    onSuccess: async () => {
      toast.success(L("تم تحديث إعداد شريط الإعلان العام.", "Platform announcement banner updated."));
      await Promise.all([utils.admin.getAnnouncement.invalidate(), utils.catalog.publicInfo.invalidate(), utils.admin.audit.invalidate()]);
    },
    onError: (e) => toast.error(errMsg(e, t)),
  });

  const emirates = (regionsQ.data ?? []).filter((r) => r.kind === "emirate");
  const segmentLabel = (seg: string) =>
    ({
      all_active: L("جميع المستخدمين النشطين", "All active users"),
      buyers: L("المشترون فقط (أفراد وشركات)", "Buyers only (individuals & companies)"),
      providers_all: L("جميع مقدمي الخدمات والشركات", "All service providers & companies"),
      providers_verified: L("المزودون الموثّقون فقط", "Verified providers only"),
      providers_unverified: L("المزودون غير الموثّقين فقط", "Unverified providers only"),
      suppliers: L("التجار والموردون فقط", "Merchants & suppliers only"),
    })[seg] ?? seg;

  const recipientCount = previewQ.data?.recipientCount ?? 0;
  const broadcastValid =
    titleAr.trim().length >= 3 &&
    titleEn.trim().length >= 3 &&
    bodyAr.trim().length >= 3 &&
    bodyEn.trim().length >= 3 &&
    (!link.trim() || (link.trim().startsWith("/") && !link.trim().startsWith("//"))) &&
    recipientCount > 0;
  const annValid =
    (!annEnabled || (annMsgAr.trim().length >= 3 && annMsgEn.trim().length >= 3)) &&
    (!annLink.trim() || (annLink.trim().startsWith("/") && !annLink.trim().startsWith("//")));

  type HistRow = NonNullable<typeof historyQ.data>[number];
  const histColumns: Column<HistRow>[] = [
    { key: "date", header: t("a.date"), cell: (r) => compactTime(r.createdAt) },
    {
      key: "title",
      header: L("العنوان", "Title"),
      searchValue: (r) => `${r.titleAr} ${r.titleEn}`,
      cell: (r) => (
        <div className="min-w-44">
          <p className="font-medium">{locale === "ar" ? r.titleAr : r.titleEn}</p>
          {r.link && <p className="text-xs text-muted-foreground" dir="ltr">{r.link}</p>}
        </div>
      ),
    },
    {
      key: "seg",
      header: L("الشريحة المستهدفة", "Target audience"),
      cell: (r) => (
        <div className="flex flex-wrap gap-1.5">
          <Tag tone="teal">{segmentLabel(r.segment)}</Tag>
          {r.emirateCode && <Tag>{r.emirateCode}</Tag>}
        </div>
      ),
    },
    { key: "count", header: L("المستلمون", "Recipients"), sortValue: (r) => r.recipientCount, cell: (r) => <Tag tone="blue"><Num>{fmtNum(r.recipientCount)}</Num></Tag> },
    { key: "prio", header: L("الأولوية", "Priority"), cell: (r) => <Tag tone={r.priority === "high" ? "amber" : "neutral"}>{r.priority === "high" ? L("عاجل", "High") : L("عادي", "Normal")}</Tag> },
    { key: "actor", header: L("بواسطة", "Sent by"), cell: (r) => r.actorName ?? "—" },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("nav.broadcast")}
        subtitle={L("إرسال إشعارات جماعية مستهدفة داخل المنصة وإدارة شريط الإعلان العام أعلى الموقع.", "Send targeted in-app broadcasts to user segments and manage the top platform announcement banner.")}
      />

      <Note tone="info" title={L("نطاق الإرسال الحالي", "Current delivery scope")}>
        {L("الإشعارات الجماعية هنا تصل فوراً إلى جرس الإشعارات داخل المنصة لجميع المستلمين المختارين، وتُسجَّل في سجل التدقيق. أما البريد الإلكتروني وإشعارات الهاتف والمتصفح والرسائل النصية وواتساب فتتطلب ربط مزود إرسال خارجي لاحقاً.", "Broadcasts sent here are delivered immediately to the in-app notification bell for all selected recipients and recorded in the audit log. Email, push, and SMS/WhatsApp require external provider integrations.")}
      </Note>

      <div className="grid gap-6 xl:grid-cols-2">
        {/* Section 1: In-app broadcast */}
        <Section
          title={L("إرسال إشعار جماعي داخل المنصة", "Send in-app broadcast")}
          description={L("اختر الشريحة المستهدفة بدقة، وراجع عدد المستلمين الفعلي قبل التأكيد.", "Select the target audience carefully and check the live recipient count before sending.")}
        >
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={L("الشريحة المستهدفة", "Target audience")} required>
                <SimpleSelect
                  value={segment}
                  onChange={(v) => setSegment(v as Segment)}
                  options={SEGMENTS.map((seg) => ({ value: seg, label: segmentLabel(seg) }))}
                  ariaLabel={L("الشريحة المستهدفة", "Target audience")}
                />
              </Field>
              <Field label={L("تصفية حسب الإمارة (اختياري)", "Filter by emirate (optional)")}>
                <SimpleSelect
                  value={emirateCode}
                  onChange={setEmirateCode}
                  options={[{ value: "", label: L("كل الإمارات", "All emirates") }, ...emirates.map((e) => ({ value: e.code, label: locale === "ar" ? e.nameAr : e.nameEn }))]}
                  ariaLabel={L("الإمارة", "Emirate")}
                />
              </Field>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-teal/30 bg-teal/5 px-4 py-3">
              <div className="flex items-center gap-2.5 text-sm">
                <Users className="size-4 text-teal" aria-hidden />
                <span className="font-medium">{L("عدد المستلمين المطابقين الآن:", "Matching active recipients now:")}</span>
              </div>
              <Tag tone={recipientCount > 0 ? "teal" : "amber"}>
                {previewQ.isFetching ? <Spinner /> : <><Num>{fmtNum(recipientCount)}</Num> {L("مستخدم", "users")}</>}
              </Tag>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={L("العنوان (بالعربية)", "Title (Arabic)")} required>
                <Input value={titleAr} maxLength={200} onChange={(e) => setTitleAr(e.target.value)} placeholder={L("مثال: فرص جديدة متاحة في قطاع المقاولات", "e.g. New opportunities in contracting")} />
              </Field>
              <Field label={L("العنوان (بالإنجليزية)", "Title (English)")} required>
                <Input dir="ltr" value={titleEn} maxLength={200} onChange={(e) => setTitleEn(e.target.value)} placeholder="e.g. New contracting opportunities available" />
              </Field>
            </div>

            <Field label={L("نص الإشعار (بالعربية)", "Message body (Arabic)")} required>
              <Textarea rows={3} value={bodyAr} maxLength={600} onChange={(e) => setBodyAr(e.target.value)} placeholder={L("اكتب رسالة واضحة ومختصرة بالعربية…", "Write a clear and concise Arabic message…")} />
            </Field>
            <Field label={L("نص الإشعار (بالإنجليزية)", "Message body (English)")} required>
              <Textarea dir="ltr" rows={3} value={bodyEn} maxLength={600} onChange={(e) => setBodyEn(e.target.value)} placeholder="Write a clear and concise English message…" />
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={L("رابط داخلي عند النقر (اختياري)", "Internal link on click (optional)")} hint={L("يجب أن يبدأ بـ / مثل /provider/opportunities", "Must start with / e.g. /provider/opportunities")}>
                <Input dir="ltr" value={link} maxLength={240} onChange={(e) => setLink(e.target.value)} placeholder="/provider/opportunities" />
              </Field>
              <Field label={L("أو اختر رابطاً سريعاً", "Or choose a quick link")}>
                <SimpleSelect
                  value={QUICK_LINKS.some((q) => q.value === link) ? link : ""}
                  onChange={setLink}
                  options={QUICK_LINKS.map((q) => ({ value: q.value, label: locale === "ar" ? q.ar : q.en }))}
                  ariaLabel={L("رابط سريع", "Quick link")}
                />
              </Field>
            </div>

            <Field label={L("أولوية الإشعار", "Notification priority")}>
              <SimpleSelect
                value={priority}
                onChange={(v) => setPriority(v as "normal" | "high")}
                options={[
                  { value: "normal", label: L("عادي", "Normal") },
                  { value: "high", label: L("عاجل / مهم", "High / important") },
                ]}
                ariaLabel={L("الأولوية", "Priority")}
              />
            </Field>

            <Field label={L("موعد الإرسال (اختياري)", "Send time (optional)")} hint={L("اتركه فارغاً للإرسال الآن، أو اختر وقتاً لاحقاً خلال 90 يوماً فيُرسل تلقائياً.", "Leave empty to send now, or pick a later time within 90 days and it goes out by itself.")}>
              <Input type="datetime-local" value={sendAt} onChange={(e) => setSendAt(e.target.value)} data-testid="broadcast-send-at" />
            </Field>

            <div className="flex justify-end pt-2">
              {sendAt ? (
                <Button disabled={!broadcastValid || scheduleMut.isPending} data-testid="broadcast-schedule" onClick={() => {
                  const at = fromLocalInput(sendAt);
                  if (!at) return;
                  scheduleMut.mutate({ segment, ...(emirateCode ? { emirateCode } : {}), titleAr: titleAr.trim(), titleEn: titleEn.trim(), bodyAr: bodyAr.trim(), bodyEn: bodyEn.trim(), ...(link.trim() ? { link: link.trim() } : {}), priority, sendAt: at });
                }}>
                  {scheduleMut.isPending ? <Spinner /> : <CalendarClock className="size-4" aria-hidden />}
                  {L("جدولة الإرسال", "Schedule broadcast")}
                </Button>
              ) : (
              <Button disabled={!broadcastValid || sendMut.isPending} onClick={() => setConfirmOpen(true)}>
                {sendMut.isPending ? <Spinner /> : <Send className="size-4" aria-hidden />}
                {L("معاينة وتأكيد الإرسال", "Review & send broadcast")}
              </Button>
              )}
            </div>
          </div>
        </Section>

        <ScheduledBroadcasts />

        {/* Section 2: Top announcement banner */}
        <Section
          title={L("شريط الإعلان العام أعلى المنصة", "Top platform announcement banner")}
          description={L("يظهر أعلى الصفحات العامة ولوحات التحكم لجميع الزوار والمستخدمين مع زر إغلاق.", "Displayed at the top of public pages and dashboards with a dismiss button.")}
        >
          <div className="space-y-4">
            <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-border bg-muted/30 p-3">
              <Checkbox checked={annEnabled} onCheckedChange={(v) => setAnnEnabled(v === true)} />
              <div>
                <p className="text-sm font-semibold">{L("تفعيل شريط الإعلان العام", "Enable platform announcement banner")}</p>
                <p className="text-xs text-muted-foreground">{L("عند التعطيل يختفي الشريط فوراً من جميع الصفحات.", "When disabled, the banner disappears immediately across all pages.")}</p>
              </div>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={L("نمط الشريط", "Banner style")}>
                <SimpleSelect
                  value={annTone}
                  onChange={(v) => setAnnTone(v as "teal" | "info" | "warn")}
                  options={[
                    { value: "teal", label: L("بارز (لون لبيبد)", "Featured (LabiBid teal)") },
                    { value: "info", label: L("رسمي (كحلي)", "Formal (navy)") },
                    { value: "warn", label: L("تنبيه (كهرماني)", "Warning (amber)") },
                  ]}
                  ariaLabel={L("نمط الشريط", "Banner style")}
                />
              </Field>
              <Field label={L("انتهاء تلقائي (اختياري)", "Auto-expiry (optional)")}>
                <Input type="datetime-local" dir="ltr" aria-label={L("انتهاء تلقائي (اختياري)", "Auto-expiry (optional)")} value={annExpires} onChange={(e) => setAnnExpires(e.target.value)} />
              </Field>
            </div>

            <Field label={L("نص الإعلان (بالعربية)", "Banner text (Arabic)")} required={annEnabled}>
              <Input value={annMsgAr} maxLength={300} onChange={(e) => setAnnMsgAr(e.target.value)} placeholder={L("مثال: التسجيل وتقديم العروض مجاني بالكامل خلال مرحلة الإطلاق.", "e.g. Registration and quoting are free at launch.")} />
            </Field>
            <Field label={L("نص الإعلان (بالإنجليزية)", "Banner text (English)")} required={annEnabled}>
              <Input dir="ltr" value={annMsgEn} maxLength={300} onChange={(e) => setAnnMsgEn(e.target.value)} placeholder="e.g. Registration and quoting are completely free at launch." />
            </Field>

            <Field label={L("رابط داخلي (اختياري)", "Internal link (optional)")}>
              <Input dir="ltr" value={annLink} maxLength={240} onChange={(e) => setAnnLink(e.target.value)} placeholder="/providers/join" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={L("نص الرابط (عربي)", "Link label (Arabic)")}>
                <Input value={annLinkAr} maxLength={80} onChange={(e) => setAnnLinkAr(e.target.value)} placeholder={L("اعرف المزيد", "Learn more")} />
              </Field>
              <Field label={L("نص الرابط (إنجليزي)", "Link label (English)")}>
                <Input dir="ltr" value={annLinkEn} maxLength={80} onChange={(e) => setAnnLinkEn(e.target.value)} placeholder="Learn more" />
              </Field>
            </div>

            {(annMsgAr.trim() || annMsgEn.trim()) && (
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">{L("معاينة فورية:", "Live preview:")}</p>
                <div
                  className={
                    annTone === "warn"
                      ? "flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/15 px-3 py-2 text-xs text-amber-950 dark:text-amber-100"
                      : annTone === "info"
                        ? "flex items-center gap-2 rounded-lg bg-navy px-3 py-2 text-xs text-white"
                        : "flex items-center gap-2 rounded-lg bg-teal px-3 py-2 text-xs text-white"
                  }
                >
                  <Megaphone className="size-4 shrink-0" aria-hidden />
                  <span>{locale === "ar" ? annMsgAr || annMsgEn : annMsgEn || annMsgAr}</span>
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2">
              <Button
                disabled={saveAnnMut.isPending || !annValid}
                onClick={() =>
                  saveAnnMut.mutate({
                    enabled: annEnabled,
                    tone: annTone,
                    messageAr: annMsgAr,
                    messageEn: annMsgEn,
                    link: annLink || null,
                    linkLabelAr: annLinkAr || null,
                    linkLabelEn: annLinkEn || null,
                    expiresAt: fromLocalInput(annExpires)?.toISOString() ?? null,
                  })
                }
              >
                {saveAnnMut.isPending ? <Spinner /> : <Save className="size-4" aria-hidden />}
                {t("a.save")}
              </Button>
            </div>
          </div>
        </Section>
      </div>

      <ReadOnlySection />

      {/* Section 3: Campaign history */}
      <Section title={L("سجل الإشعارات الجماعية السابقة", "Recent broadcast history")}>
        {historyQ.error ? (
          <ErrorState error={historyQ.error} onRetry={() => void historyQ.refetch()} />
        ) : (
          <DataTable
            data={historyQ.data}
            columns={histColumns}
            rowKey={(r) => r.id}
            isLoading={historyQ.isLoading}
            exportName="admin-broadcast-history"
            initialPageSize={10}
            pageSizeOptions={[10, 25]}
            emptyTitle={L("لم تُرسل حملات إشعارات جماعية بعد", "No broadcasts sent yet")}
          />
        )}
      </Section>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={L("تأكيد إرسال الإشعار الجماعي", "Confirm broadcast delivery")}
        description={L(
          `سيصل هذا الإشعار فوراً إلى جرس الإشعارات لدى ${recipientCount} مستخدم في شريحة «${segmentLabel(segment)}». لا يمكن التراجع بعد الإرسال.`,
          `This notification will be delivered immediately to ${recipientCount} active users in "${segmentLabel(segment)}". This action cannot be undone.`,
        )}
        confirmLabel={L("إرسال الآن", "Send now")}
        pending={sendMut.isPending}
        onConfirm={() => {
          sendMut.mutate({
            segment,
            ...(emirateCode ? { emirateCode } : {}),
            titleAr: titleAr.trim(),
            titleEn: titleEn.trim(),
            bodyAr: bodyAr.trim(),
            bodyEn: bodyEn.trim(),
            ...(link.trim() ? { link: link.trim() } : {}),
            priority,
          });
        }}
      >
        <div className="rounded-lg border border-border bg-muted/30 p-3 text-sm">
          <div className="flex items-center gap-2 font-semibold">
            <Bell className="size-4 text-teal" aria-hidden />
            <span>{locale === "ar" ? titleAr : titleEn}</span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{locale === "ar" ? bodyAr : bodyEn}</p>
        </div>
      </ConfirmDialog>
    </div>
  );
}

/** Maintenance (read-only) mode: browsing stays open, saving is paused for everyone, staff included. */
function ReadOnlySection() {
  const { L, t } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.admin.getReadOnly.useQuery();
  const [ar, setAr] = useState("");
  const [en, setEn] = useState("");
  const [confirm, setConfirm] = useState<null | boolean>(null);
  useEffect(() => { if (q.data) { setAr(q.data.source === "setting" ? q.data.messageAr : ""); setEn(q.data.source === "setting" ? q.data.messageEn : ""); } }, [q.data]);
  const save = trpc.admin.setReadOnly.useMutation({
    onSuccess: (r) => { toast.success(r.enabled ? L("وضع الصيانة مفعّل", "Maintenance mode is on") : L("عاد الموقع للعمل الطبيعي", "The site is back to normal")); void utils.admin.getReadOnly.invalidate(); void utils.catalog.publicInfo.invalidate(); setConfirm(null); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  if (q.error) return <Section title={L("وضع الصيانة", "Maintenance mode")}><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Section>;
  const on = Boolean(q.data?.enabled);
  return (
    <Section
      title={L("وضع الصيانة (قراءة فقط)", "Maintenance mode (read-only)")}
      description={L("يبقى التصفح والدخول متاحين، لكن لا يُحفظ أي تغيير لأي شخص (فريق المنصة أيضاً)، وتتوقف المهام الخلفية. استخدمه أثناء نقل البيانات أو الترقية.", "Browsing and sign-in stay open, but nothing is saved for anyone (staff included) and background jobs pause. Use it while moving data or upgrading.")}
    >
      <div className="space-y-4" data-testid="read-only-section" data-on={on ? "1" : "0"}>
        <div className="flex flex-wrap items-center gap-2">
          {q.isLoading ? <Spinner /> : on ? <Tag tone="amber">{L("مفعّل", "On")}</Tag> : <Tag tone="green">{L("الموقع يعمل طبيعياً", "Site works normally")}</Tag>}
          {q.data?.lockedByServer ? <span className="text-xs text-muted-foreground">{L("مفعّل من إعدادات الخادم (LABBIO_READ_ONLY) ولا يُطفأ من هنا.", "Set on the server (LABBIO_READ_ONLY); it cannot be switched off here.")}</span> : null}
        </div>
        {!on ? <div className="grid gap-3 sm:grid-cols-2">
          <Field label={L("الرسالة بالعربية (اختيارية)", "Arabic message (optional)")}><Textarea value={ar} onChange={(e) => setAr(e.target.value)} maxLength={300} rows={2} dir="rtl" placeholder="الموقع في وضع الصيانة. يمكنك التصفح، لكن لا يمكن حفظ أي تغيير مؤقتاً." /></Field>
          <Field label={L("الرسالة بالإنجليزية (اختيارية)", "English message (optional)")}><Textarea value={en} onChange={(e) => setEn(e.target.value)} maxLength={300} rows={2} dir="ltr" placeholder="The site is under maintenance. You can browse, but changes cannot be saved for now." /></Field>
        </div> : <p className="text-sm">{q.data?.messageAr}</p>}
        <div className="flex justify-end">
          {on
            ? <Button variant="outline" disabled={save.isPending || q.data?.lockedByServer} onClick={() => setConfirm(false)} data-testid="read-only-off">{L("إيقاف وضع الصيانة", "Switch maintenance mode off")}</Button>
            : <Button variant="destructive" disabled={save.isPending || q.isLoading} onClick={() => setConfirm(true)} data-testid="read-only-on">{L("تفعيل وضع الصيانة", "Switch maintenance mode on")}</Button>}
        </div>
      </div>
      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title={confirm ? L("تفعيل وضع الصيانة؟", "Switch maintenance mode on?") : L("إيقاف وضع الصيانة؟", "Switch maintenance mode off?")}
        description={confirm ? L("خلال ثوانٍ لن يتمكن أحد من حفظ أي شيء: لا طلبات ولا عروض ولا رسائل ولا ملفات. يظهر شريط للجميع يشرح السبب.", "Within seconds nobody can save anything: no requests, offers, messages or files. Everyone sees a banner explaining why.") : L("يعود الحفظ والمهام الخلفية للعمل فوراً.", "Saving and background jobs resume right away.")}
        confirmLabel={confirm ? L("تفعيل", "Switch on") : L("إيقاف", "Switch off")}
        destructive={Boolean(confirm)}
        pending={save.isPending}
        onConfirm={() => save.mutate(confirm ? { enabled: true, messageAr: ar, messageEn: en } : { enabled: false })}
      />
    </Section>
  );
}

export default function AdminBroadcast() {
  return (
    <CapGate cap="settings.manage">
      <BroadcastContent />
    </CapGate>
  );
}

/** Broadcasts waiting for their time, and those already sent from the schedule. */
function ScheduledBroadcasts() {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const q = trpc.adminTools.scheduledBroadcasts.useQuery();
  const cancel = trpc.adminTools.cancelScheduledBroadcast.useMutation({
    onSuccess: async () => { toast.success(L("أُلغيت الرسالة المجدولة.", "Scheduled broadcast cancelled.")); await utils.adminTools.scheduledBroadcasts.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const statusText: Record<string, { l: string; tone: "teal" | "neutral" | "gold" | "red" }> = {
    scheduled: { l: L("بانتظار موعده", "Waiting"), tone: "gold" },
    sending: { l: L("قيد الإرسال", "Sending"), tone: "gold" },
    sent: { l: L("أُرسلت", "Sent"), tone: "teal" },
    cancelled: { l: L("ملغاة", "Cancelled"), tone: "neutral" },
    failed: { l: L("تعذّر الإرسال", "Failed"), tone: "red" },
  };
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const rows = q.data ?? [];
  if (!rows.length) return null;
  return (
    <Section title={L("الرسائل المجدولة", "Scheduled broadcasts")} description={L("تُرسل تلقائياً في موعدها إلى الشريحة المختارة وقت الإرسال.", "Sent automatically at their time, to the chosen group as it is then.")}>
      <ul className="divide-y" data-testid="scheduled-broadcasts">
        {rows.map((b) => {
          const p = b.payload as { titleAr?: string; titleEn?: string };
          const st = statusText[b.status] ?? statusText.scheduled;
          return (
            <li key={b.id} className="flex flex-wrap items-center gap-3 py-3 text-sm">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{L(p.titleAr ?? "", p.titleEn ?? "")}</span>
                <span className="block text-xs text-muted-foreground">{compactTime(b.sendAt)}{b.createdByName ? ` · ${b.createdByName}` : ""}{b.status === "sent" && b.recipientCount != null ? ` · ${L(`${b.recipientCount} مستلم`, `${b.recipientCount} recipients`)}` : ""}</span>
              </span>
              <Tag tone={st.tone}>{st.l}</Tag>
              {b.status === "scheduled" && <Button variant="outline" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate({ id: b.id })}><X className="size-4" />{L("إلغاء", "Cancel")}</Button>}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
