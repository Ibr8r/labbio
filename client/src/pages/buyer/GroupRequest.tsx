import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { Link, useLocation, useParams } from "wouter";
import { toast } from "sonner";
import { Clock, Copy, LogIn, MapPin, MessageCircle, QrCode, Share2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { EmptyState, ErrorState, Field, Note, PageHeader, PageSkeleton, Section, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { errMsg, fmtDate, fmtDateTime } from "@/lib/format";
import { emirateLabel } from "./Sites";

const joinUrl = (code: string) => `${window.location.origin}/group/${code}`;

async function share(code: string, title: string, L: (ar: string, en: string) => string) {
  const url = joinUrl(code);
  const text = L(`انضم لطلبنا الجماعي «${title}» واحصل على سعر أفضل`, `Join our group request «${title}» for a better price`);
  if (navigator.share) { try { await navigator.share({ title, text, url }); return; } catch { /* closed */ } }
  await navigator.clipboard?.writeText(url).catch(() => undefined);
  toast.success(L("نُسخ رابط الانضمام", "Join link copied"));
}

const whatsappHref = (code: string, title: string, L: (ar: string, en: string) => string) =>
  `https://wa.me/?text=${encodeURIComponent(`${L(`انضم لطلبنا الجماعي «${title}» واحصل على سعر أفضل`, `Join our group request «${title}» for a better price`)}\n${joinUrl(code)}`)}`;

/** The join link as a QR code, for a notice in the building lobby or lift. */
function JoinQr({ code }: { code: string }) {
  const { L } = useI18n();
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => { let on = true; void QRCode.toDataURL(joinUrl(code), { margin: 1, width: 180 }).then((x) => on && setSrc(x)).catch(() => undefined); return () => { on = false; }; }, [code]);
  if (!src) return null;
  return <figure className="inline-flex flex-col items-center gap-1 rounded-lg border border-border bg-white p-2" data-testid="group-qr"><img src={src} alt={L("رمز QR لرابط الانضمام", "QR code of the join link")} width={140} height={140} /><figcaption className="text-[11px] text-slate-600">{L("امسح الرمز للانضمام", "Scan to join")}</figcaption></figure>;
}

/** «يُنشر تلقائياً بعد …»: the time left before the request publishes by itself. */
export function AutoPublishNote({ at }: { at: Date | string | null | undefined }) {
  const { L, locale } = useI18n();
  if (!at) return null;
  const ms = new Date(at).getTime() - Date.now();
  const h = Math.max(0, Math.round(ms / 3_600_000));
  return <p className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="group-auto-publish"><Clock className="size-3.5 text-teal" aria-hidden />{ms <= 0 ? L("يُنشر الطلب الآن تلقائياً…", "The request is publishing now…") : L(`يُنشر الطلب تلقائياً بعد نحو ${h} ساعة (${fmtDateTime(at, locale)}). إن لم ينضم أحد يُنشر باسم المنظّم وحده.`, `The request publishes by itself in about ${h} hours (${fmtDateTime(at, locale)}). If nobody joins, it publishes for the organizer alone.`)}</p>;
}

/**
 * «اعرضه للجيران القريبين»: the organizer shows the open group in «حارتي». Only an approximate point (~100 m, from the
 * browser when they press the button) and the building or compound name are kept; never the address or their name.
 */
function NearbyListing({ requestId, listing }: { requestId: string; listing: { listed: boolean; hasPoint: boolean; community: string | null; area: string | null } }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [community, setCommunity] = useState(listing.community ?? "");
  const [locating, setLocating] = useState(false);
  const set = trpc.groupRequest.setListing.useMutation({
    onSuccess: (_x, v) => { toast.success(v.listed ? L("طلبك ظاهر الآن للجيران القريبين في «حارتي»", "Your request now shows to nearby neighbours in «My neighbourhood»") : L("أُخفي الطلب عن قائمة الجيران؛ يبقى الرابط يعمل", "Hidden from the neighbours list; the link still works")); void utils.groupRequest.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const withPoint = () => {
    if (!navigator.geolocation) { set.mutate({ requestId, listed: true, community }); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => { setLocating(false); set.mutate({ requestId, listed: true, community, near: { lat: pos.coords.latitude, lng: pos.coords.longitude } }); },
      () => { setLocating(false); set.mutate({ requestId, listed: true, community }); },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 },
    );
  };
  return <div className="space-y-2 rounded-lg border border-dashed border-border p-3" data-testid="group-listing">
    <p className="flex items-center gap-2 text-sm font-medium"><MapPin className="size-4 text-teal" aria-hidden />{L("اعرضه للجيران القريبين", "Show to nearby neighbours")}{listing.listed && <Tag tone="green">{L("ظاهر", "Showing")}</Tag>}</p>
    <p className="text-xs text-muted-foreground">{L("يظهر طلبك في «حارتي» لمن يسكن قريباً منك بمسافة تقريبية فقط، دون عنوانك أو اسمك.", "Your request shows in «My neighbourhood» to people living near you, with an approximate distance only, never your address or name.")}</p>
    <div className="flex flex-wrap items-end gap-2">
      <Field label={L("اسم البناية أو المجمّع (اختياري)", "Building or compound (optional)")} htmlFor={`gl-${requestId}`}><Input id={`gl-${requestId}`} value={community} onChange={(e) => setCommunity(e.target.value)} className="w-56" /></Field>
      <Button size="sm" onClick={withPoint} disabled={set.isPending || locating} data-testid="group-list">{set.isPending || locating ? <Spinner /> : <MapPin className="size-4" aria-hidden />}{listing.listed ? L("حدّث الموقع والاسم", "Update location and name") : L("اعرضه بموقعي التقريبي", "Show with my approximate location")}</Button>
      {listing.listed && <Button size="sm" variant="ghost" onClick={() => set.mutate({ requestId, listed: false })} disabled={set.isPending}>{L("إخفاء من القائمة", "Hide from the list")}</Button>}
    </div>
  </div>;
}

/**
 * On my personal draft: invite neighbours (same building or compound) to join one request. Their units add up;
 * after award each one gets their own contract and project, pays their share and rates the provider.
 */
export function GroupPanel({ request }: { request: { id: string; title: string; status: string; buyerOrgId: string | null; competitionMode: string; requestType: string; items: Array<{ quantity: string }>; groupCode?: string | null; sourcingProjectId?: string | null } }) {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const members = trpc.groupRequest.members.useQuery({ requestId: request.id });
  const [units, setUnits] = useState(() => Math.max(1, Math.round(Number(request.items[0]?.quantity ?? 1))) || 1);
  const [wait, setWait] = useState<0 | 24 | 48 | 72>(48);
  const done = () => { void utils.groupRequest.invalidate(); void utils.request.invalidate(); };
  const open = trpc.groupRequest.open.useMutation({ onSuccess: (x) => { toast.success(L("فُتح الطلب الجماعي — شارك الرابط مع جيرانك", "Group opened — share the link with your neighbours")); done(); void share(x.code, request.title, L); }, onError: (e) => toast.error(errMsg(e, t)) });
  const [showQr, setShowQr] = useState(() => new URLSearchParams(window.location.search).get("group") === "1");
  const close = trpc.groupRequest.close.useMutation({ onSuccess: () => { toast.success(L("أُوقف الطلب الجماعي", "Group stopped")); done(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const m = members.data;
  const eligible = !request.buyerOrgId && !request.sourcingProjectId && request.competitionMode === "rfq" && (request.requestType === "service" || request.requestType === "recurring") && request.items.length === 1;
  if (!m) return null;
  if (!m.code && (request.status !== "draft" || !eligible)) return null;
  return <div data-testid="group-panel"><Section title={<span className="flex items-center gap-2"><Users className="size-4 text-teal" aria-hidden />{L("طلب جماعي مع الجيران", "Group request with neighbours")}</span>}
    description={L("اجمع طلبك مع جيرانك في نفس البناية أو المجمع لسعر أفضل. كل جار يضيف وحداته وعنوانه، وبعد الترسية يحصل كل واحد على عقده ومشروعه ويدفع حصته ويقيّم بنفسه.", "Combine your request with neighbours in the same building or compound for a better price. Each adds their units and address; after award each gets their own contract and project, pays their share and rates on their own.")}>
    {!m.code ? <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); open.mutate({ requestId: request.id, units, ...(wait ? { waitHours: wait } : {}) }); }}>
      <Field label={L("وحداتي أنا", "My own units")} htmlFor="group-units"><Input id="group-units" type="number" min={1} max={500} value={units} onChange={(e) => setUnits(Math.max(1, Number(e.target.value) || 1))} className="w-28" dir="ltr" /></Field>
      <Field label={L("النشر التلقائي بعد", "Publish by itself after")} htmlFor="group-wait"><select id="group-wait" value={wait} onChange={(e) => setWait(Number(e.target.value) as 0 | 24 | 48 | 72)} className="h-9 rounded-lg border border-input bg-card px-2 text-sm"><option value={24}>{L("24 ساعة", "24 hours")}</option><option value={48}>{L("48 ساعة", "48 hours")}</option><option value={72}>{L("3 أيام", "3 days")}</option><option value={0}>{L("لا، أنشره بنفسي", "No, I publish it myself")}</option></select></Field>
      <Button type="submit" disabled={open.isPending} data-testid="group-open">{open.isPending ? <Spinner /> : <Share2 className="size-4" />}{L("افتح للجيران", "Open to neighbours")}</Button>
    </form> : <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone={m.open ? "green" : "neutral"}>{m.open ? L("مفتوح للانضمام", "Open to join") : L("مغلق — انتهت مدة العروض", "Closed — offers period ended")}</Tag>
        <Tag tone="blue">{L(`${m.members.length} مشاركين · ${m.totalUnits} وحدة`, `${m.members.length} members · ${m.totalUnits} units`)}</Tag>
        <code className="rounded bg-muted px-2 py-0.5 text-xs" dir="ltr" data-testid="group-code">{m.code}</code>
      </div>
      {m.open && <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void share(m.code!, request.title, L)} data-testid="group-share"><Share2 className="size-4" />{L("شارك الرابط", "Share link")}</Button>
        <Button size="sm" variant="outline" asChild><a href={whatsappHref(m.code!, request.title, L)} target="_blank" rel="noopener noreferrer" data-testid="group-whatsapp"><MessageCircle className="size-4" />{L("واتساب", "WhatsApp")}</a></Button>
        <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard?.writeText(joinUrl(m.code!)); toast.success(L("نُسخ الرابط", "Link copied")); }}><Copy className="size-4" />{L("نسخ", "Copy")}</Button>
        <Button size="sm" variant="ghost" onClick={() => setShowQr((v) => !v)} aria-expanded={showQr}><QrCode className="size-4" />{L("رمز QR", "QR code")}</Button>
        {m.members.length <= 1 && <Button size="sm" variant="ghost" disabled={close.isPending} onClick={() => close.mutate({ requestId: request.id })}>{L("إيقاف الطلب الجماعي", "Stop the group")}</Button>}
      </div>}
      <ul className="divide-y divide-border rounded-lg border border-border text-sm">
        {m.members.map((x) => <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
          <span>{x.isOrganizer ? L("أنت (المنظّم)", "You (organizer)") : x.name ?? L("جار", "Neighbour")} {x.note && <span className="text-xs text-muted-foreground">— {x.note}</span>}</span>
          <span className="flex items-center gap-2"><Tag>{L(`${x.units} وحدة`, `${x.units} units`)}</Tag><span className="text-xs text-muted-foreground">{fmtDate(x.joinedAt, locale)}</span></span>
        </li>)}
      </ul>
      {m.open && showQr && <JoinQr code={m.code!} />}
      {m.open && <NearbyListing requestId={request.id} listing={m.listing} />}
      {m.open && <AutoPublishNote at={m.autoPublishAt} />}
      {m.open && m.status === "draft" && <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" asChild data-testid="group-publish-now"><Link href={`/app/requests/${request.id}/edit?publish=1`}>{L("انشر الطلب الآن", "Publish the request now")}</Link></Button>
        <span className="text-xs text-muted-foreground">{L("أو اتركه يُنشر تلقائياً عند انتهاء مدة الانتظار.", "Or let it publish by itself when the wait ends.")}</span>
      </div>}
      {m.open && (m.status !== "draft"
        ? <Note tone="info">{L("الطلب منشور والانضمام مفتوح حتى إغلاق العروض. كل جار ينضم يزيد عدد الوحدات، ويُحسب الإجمالي من سعر الوحدة عند الترسية.", "The request is published and joining stays open until offers close. Each neighbour adds units; the total follows the unit price at award.")}</Note>
        : m.members.length < 2
        ? <Note tone="info">{L("لم ينضم أحد بعد. يمكنك النشر الآن، ويبقى الانضمام مفتوحاً حتى إغلاق العروض.", "Nobody has joined yet. You can publish now; joining stays open until offers close.")}</Note>
        : <Note tone="info">{L("عند النشر تُجمع الوحدات في بند واحد، ويبقى الانضمام مفتوحاً حتى إغلاق العروض. يرى المزوّد العدد الكلي فقط، وتصل عناوين المشاركين لمن يُرسى عليه.", "On publishing, units add up in one line and joining stays open until offers close. Providers see only the total; addresses go to the awarded provider.")}</Note>)}
    </div>}
  </Section></div>;
}

/** /group/:code — what the group is about, and joining with my units and address (sign-in needed to join). */
export default function GroupJoinPage() {
  const { t, L, locale } = useI18n();
  const { code = "" } = useParams<{ code: string }>();
  const [, navigate] = useLocation();
  const me = trpc.auth.me.useQuery(undefined, { retry: false, staleTime: 60_000 });
  const q = trpc.groupRequest.preview.useQuery({ code }, { enabled: code.length >= 6 });
  const utils = trpc.useUtils();
  const [units, setUnits] = useState(1);
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const join = trpc.groupRequest.join.useMutation({ onSuccess: () => { toast.success(L("انضممت للطلب الجماعي", "You joined the group request")); void utils.groupRequest.invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const leave = trpc.groupRequest.leave.useMutation({ onSuccess: () => { toast.success(L("غادرت الطلب الجماعي", "You left the group")); void utils.groupRequest.invalidate(); }, onError: (e) => toast.error(errMsg(e, t)) });
  const g = q.data;
  return <div className="container max-w-2xl py-8">
    {q.isLoading ? <PageSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : !g ? <EmptyState icon={<Users className="size-6" />} title={L("الرابط غير صحيح أو انتهى", "This link is wrong or has ended")} /> : <>
      <PageHeader title={g.title} subtitle={<span className="flex flex-wrap items-center gap-2"><Tag tone="teal">{L("طلب جماعي", "Group request")}</Tag>{g.category && <span>{L(g.category.nameAr, g.category.nameEn)}</span>}<span className="flex items-center gap-1"><MapPin className="size-3.5" />{[emirateLabel(g.emirateCode, L), g.city, g.area].filter(Boolean).join(" · ")}</span></span>} />
      <Section>
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{g.description}</p>
        <div className="mt-4 flex flex-wrap gap-2 text-sm"><Tag tone="blue">{L(`${g.members} مشاركين`, `${g.members} members`)}</Tag><Tag>{L(`${g.totalUnits} وحدة حتى الآن`, `${g.totalUnits} units so far`)}</Tag>{g.startDate && <Tag>{L(`البدء ${fmtDate(g.startDate, locale)}`, `Start ${fmtDate(g.startDate, locale)}`)}</Tag>}</div>
        {g.open && <div className="mt-2"><AutoPublishNote at={g.autoPublishAt} /></div>}
        <Note tone="privacy" className="mt-4">{L("لا نعرض أسماء المشاركين أو عناوينهم. عنوانك يصل فقط للمزوّد الذي يُرسى عليه الطلب، وتحصل على عقدك ومشروعك وفاتورتك باسمك، وتقيّم المزوّد بنفسك.", "Members' names and addresses are not shown. Your address goes only to the awarded provider; you get your own contract, project and invoice, and you rate the provider yourself.")}</Note>
      </Section>
      <div className="mt-4">
        {g.isOrganizer ? <Note tone="info">{L("أنت منظّم هذا الطلب.", "You organize this request.")} <Link href={`/app/requests/${g.requestId}`} className="font-medium underline">{L("افتح الطلب", "Open the request")}</Link></Note>
          : g.myUnits != null ? <Note tone="success" title={L("أنت مشارك في هذا الطلب", "You are part of this request")}>
            <p>{L(`وحداتك: ${g.myUnits}`, `Your units: ${g.myUnits}`)} · {g.open ? L("يمكنك تعديل وحداتك أو المغادرة حتى إغلاق العروض.", "You can change your units or leave until offers close.") : <StatusBadge kind="request" status={g.status} />}</p>
            {g.open && <Button size="sm" variant="ghost" className="mt-2" disabled={leave.isPending} onClick={() => leave.mutate({ requestId: g.requestId })}>{L("مغادرة", "Leave")}</Button>}
          </Note>
          : !g.open ? <Note tone="warn">{L("أُغلق الانضمام: انتهت مدة استقبال العروض.", "Joining is closed: the offers period has ended.")}</Note>
          : !me.data ? <Section><p className="text-sm">{L("سجّل الدخول للانضمام بوحداتك وعنوانك.", "Sign in to join with your units and address.")}</p><Button className="mt-3" onClick={() => navigate(`/login?next=${encodeURIComponent(`/group/${code}`)}`)}><LogIn className="size-4" />{t("nav.login")}</Button></Section>
          : <Section title={L("انضم للطلب", "Join the request")}>
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); join.mutate({ code, units, addressLine: address, notes: notes || undefined }); }}>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={L("عدد الوحدات", "Units")} htmlFor="join-units" hint={g.unit ?? undefined}><Input id="join-units" type="number" min={1} max={500} value={units} onChange={(e) => setUnits(Math.max(1, Number(e.target.value) || 1))} dir="ltr" data-testid="join-units" /></Field>
                <Field label={L("عنوانك (شقة/فيلا)", "Your address (flat/villa)")} htmlFor="join-address" required className="sm:col-span-2" hint={L("خاص: يصل للمزوّد بعد الترسية فقط", "Private: goes to the provider after award only")}><Input id="join-address" value={address} onChange={(e) => setAddress(e.target.value)} minLength={3} maxLength={300} required data-testid="join-address" /></Field>
              </div>
              <Field label={L("ملاحظة للمنظّم (اختياري)", "Note for the organizer (optional)")} htmlFor="join-notes"><Input id="join-notes" value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} /></Field>
              <Button type="submit" disabled={join.isPending} data-testid="join-submit">{join.isPending && <Spinner />}{L("انضم", "Join")}</Button>
            </form>
          </Section>}
      </div>
    </>}
  </div>;
}

/** The group requests I joined (organized by someone else), with my project once awarded. */
export function JoinedGroups() {
  const { L, locale } = useI18n();
  const q = trpc.groupRequest.joined.useQuery(undefined, { retry: false });
  const rows = q.data ?? [];
  if (!rows.length) return null;
  return <div data-testid="joined-groups"><Section title={L("طلبات جماعية انضممت لها", "Group requests I joined")}>
    <ul className="divide-y divide-border rounded-lg border border-border text-sm">
      {rows.map((g) => <li key={g.requestId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
        <div className="min-w-0"><p className="font-medium">{g.title}</p><p className="text-xs text-muted-foreground">{L(`وحداتي ${g.myUnits} من ${g.totalUnits} · ${g.members} مشاركين`, `My units ${g.myUnits} of ${g.totalUnits} · ${g.members} members`)} · {fmtDateTime(g.quotesDeadline, locale)}</p></div>
        <div className="flex items-center gap-2"><StatusBadge kind="request" status={g.status} />
          {g.projectId ? <Button size="sm" asChild><Link href={`/app/projects/${g.projectId}`}>{L("مشروعي", "My project")}</Link></Button> : g.code ? <Button size="sm" variant="outline" asChild><Link href={`/group/${g.code}`}>{L("التفاصيل", "Details")}</Link></Button> : null}
        </div>
      </li>)}
    </ul>
  </Section></div>;
}
