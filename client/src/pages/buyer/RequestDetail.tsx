import { SiteFacts, type SiteDetails } from "./Sites";
import { orgCan } from "../../../../server/domain/permissions";
import type { OrgRole } from "../../../../server/domain/constants";
import { GroupPanel } from "./GroupRequest";
import { VisitSlotsEditor } from "../shared/SiteVisits";
import { useBuyerBase, useCanonicalArea } from "@/pages/shared/common";
import { ShareLink } from "@/components/app/CalendarShare";
import { useState } from "react";
import { RequestQuestions, useOpenQuestionCount } from "../shared/RequestQuestions";
import { noOfferAlertDue } from "@shared/noOffers";
import { Link, useLocation, useParams, useSearch } from "wouter";
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Copy, EyeOff, Pencil, Users, X } from "lucide-react";
import { listHref, restoreScrollOnNextNavigation } from "@/lib/listContext";
import { RelatedRecords } from "../shared/RelatedRecords";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { useMe } from "@/lib/me";
import { RequestOwnerTag } from "@/components/app/RequestOwnerTag";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ConfirmDialog, Countdown, EmptyState, ErrorState, Field, Note, Num, PageHeader, PageSkeleton, PrivacyNote, Section, Spinner, StatusBadge, Tag } from "@/components/app/ui";
import { AuctionRoom } from "@/pages/shared/DealsViews";
import OffersPanel from "./OffersPanel";
import TenderPanel from "./TenderPanel";
import { ApprovalsPanel, OverviewPanel, RevealIdentities, TimelinePanel } from "./RequestSections";
import { RequestJourney } from "./RequestJourney";
import { RequestNextStep } from "./RequestNextStep";
import { REPEATABLE_STATUSES, RepeatRequestButton } from "./RepeatRequest";
import { SaveTemplateButton } from "@/pages/company/RequestTemplates";
import { ExtendDeadline } from "./ExtendDeadline";
import { AwardRecoveryPanel } from "./AwardRecoveryPanel";
import { EDITABLE_STATUSES, ModeBadge, VisibilityBadge, canDecide, useBuyerCatalog } from "./_shared";

export default function RequestDetail() {
  const buyerBase = useBuyerBase();
  const { t, L, locale } = useI18n();
  const params = useParams<{ id: string }>();
  const [, nav] = useLocation();
  const id = params.id;
  const me = useMe();
  const catalog = useBuyerCatalog();
  const regions = trpc.catalog.regions.useQuery(undefined, { staleTime: 60_000 });
  const request = trpc.request.get.useQuery({ id }, { enabled: !!id, refetchInterval: (q) => q.state.data?.status === "published" ? 20_000 : false });
  useCanonicalArea(request.data);
  // new offers appear while the page is open (RC-3)
  const compare = trpc.quote.compare.useQuery({ requestId: id }, { enabled: !!id, refetchInterval: request.data?.status === "published" ? 20_000 : false });
  const awards = trpc.award.forRequest.useQuery({ id }, { enabled: !!id });
  // E2E-F1: an award cancelled before signing puts the request back to the buyer's decision
  const recovery = trpc.award.recovery.useQuery({ requestId: id }, { enabled: !!id });
  const approvals = trpc.org.myApprovals.useQuery(undefined);
  const auction = trpc.auction.state.useQuery({ requestId: id }, { enabled: !!id && !!request.data?.auction, refetchInterval: request.data?.status === "published" ? 5_000 : false });
  const matchEligible = Boolean(request.data?.categoryId && ["draft", "pending_approval", "published"].includes(request.data.status));
  const matching = trpc.request.matchingCount.useQuery(
    {
      id: request.data?.id,
      categoryId: request.data?.categoryId ?? "",
      emirateCode: request.data?.emirateCode ?? undefined,
      executionMode: (request.data?.executionMode ?? "onsite") as "onsite" | "remote" | "hybrid",
      visibility: (request.data?.visibility ?? "public") as "public" | "invited" | "approved_suppliers",
    },
    { enabled: matchEligible, staleTime: 30_000 },
  );
  const widerArea = trpc.request.matchingCount.useQuery(
    {
      id: request.data?.id,
      categoryId: request.data?.categoryId ?? "",
      executionMode: (request.data?.executionMode ?? "onsite") as "onsite" | "remote" | "hybrid",
      visibility: (request.data?.visibility ?? "public") as "public" | "invited" | "approved_suppliers",
    },
    { enabled: Boolean(request.data?.status === "published" && request.data.categoryId && request.data.emirateCode && request.data.executionMode !== "remote"), staleTime: 60_000 },
  );
  const search = useSearch();
  // a tab named in the link wins; otherwise the page opens where the decision is (an unanswered question, then the offers)
  const [picked, setTab] = useState<string | null>(() => { const t = new URLSearchParams(search).get("tab"); return t === "auction" ? "offers" : t; });
  const showQuestions = !!request.data && !["draft", "pending_approval"].includes(request.data.status);
  const openQuestions = useOpenQuestionCount(id, showQuestions);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");
  const utils = trpc.useUtils();
  const cancel = trpc.request.cancel.useMutation({ onSuccess: () => { setCancelOpen(false); setReason(""); void utils.request.get.invalidate({ id }); void utils.request.mine.invalidate(); void utils.quote.compare.invalidate({ requestId: id }); void utils.org.myApprovals.invalidate(); toast.success(L("أُلغي الطلب.", "Request cancelled.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  const duplicate = trpc.request.duplicate.useMutation({ onSuccess: (result) => { void utils.request.mine.invalidate(); nav(`${buyerBase}/requests/${result.id}/edit`); toast.success(L("أُنشئت نسخة جديدة كمسودة. راجع التفاصيل قبل نشرها.", "A new copy was created as a draft. Review it before publishing.")); }, onError: (e) => toast.error(errMsg(e, t)) });
  if (request.isLoading || me.isLoading) return <PageSkeleton />;
  if (request.error) return <ErrorState error={request.error} onRetry={() => void request.refetch()} />;
  if (!request.data) return <EmptyState title={t("e.notFound")} hint={L("لم نجد الطلب ضمن صلاحيات حسابك.", "This request was not found within your account permissions.")} action={<Button asChild><Link href={`${buyerBase}/requests`}>{t("nav.requests")}</Link></Button>} />;
  const r = request.data;
  const role = me.data?.memberships.find((m) => m.orgId === r.buyerOrgId)?.role;
  const own = r.buyerUserId === me.data?.user.id;
  const decide = canDecide(role, own);
  // AUD-8: a draft can be finished by anyone who may create requests; a request already out needs the right to publish
  // (the server's own rule, same permission table), so an employee is not sent to an edit page that cannot save
  const canEdit = (!r.buyerOrgId && own) || (r.status === "draft" ? orgCan(role as OrgRole, "request.create") : orgCan(role as OrgRole, "request.publish"));
  const canPublish = (!r.buyerOrgId && own) || ["owner", "manager", "procurement"].includes(role ?? "");
  const editable = EDITABLE_STATUSES.includes(r.status);
  const auctionState = auction.data;
  const serverOffset = auctionState?.role === "buyer" ? new Date(auctionState.serverNow).getTime() - Date.now() : 0;
  const auctionExpired = !!r.auction && (auctionState?.role === "buyer" ? new Date(auctionState.endAt).getTime() <= new Date(auctionState.serverNow).getTime() : new Date(r.auction.endAt).getTime() <= Date.now());
  // an auction's real end moves with anti-snipe extensions: read it from the live auction state when there is one
  const offersDeadline = r.auction && auctionState?.endAt ? auctionState.endAt : r.quotesDeadline;
  const cancelled = r.status === "cancelled";
  const canCancel = !r.tender && ["draft", "pending_approval", "published", "closed", "no_award", "expired"].includes(r.status) && canPublish;
  const scopedApprovals = (approvals.data ?? []).filter((a) => a.entityType === "service_request" && a.entityId === r.id && a.status === "pending");
  const showApprovals = r.status === "pending_approval" || scopedApprovals.length > 0;
  const awarded = ["awarded", "partially_awarded", "in_progress", "completed"].includes(r.status);
  const offersCount = compare.data?.offers.length;
  const deciding = Boolean(recovery.data?.deciding);
  const remainingItemsCount = r.items.filter((i) => Number(i.awardedQuantity) < Number(i.quantity)).length;
  const matchedCount = matching.data?.count;
  const revealData = awards.data?.filter((a) => a.contract);
  const repeatable = REPEATABLE_STATUSES.includes(r.status);
  const canInviteBack = canEdit && !!revealData?.length;
  // one-click extension: not for auctions or tenders, which keep their own timing
  const canExtend = canPublish && !r.tender && r.competitionMode !== "auction";
  const closesSoon = new Date(r.quotesDeadline).getTime() - Date.now() < 24 * 3600_000;
  const showTender = Boolean(r.tender || (r.buyerOrgId && r.status === "draft"));
  const tenderLocked = Boolean(r.tender && compare.error && /TENDER_/.test(compare.error.message));
  const autoTab = showQuestions && openQuestions > 0 ? "questions" : offersCount && ["published", "closed", "partially_awarded"].includes(r.status) ? "offers" : "overview";
  const tab = picked ?? autoTab;
  const projects = (awards.data ?? []).flatMap((x) => (x.project ? [x.project] : []));
  const offersForStep = compare.data && "sealed" in compare.data && compare.data.sealed ? compare.data.offers : (compare.data?.offers as Array<{ id: string; total?: number; currency?: string; excluded?: unknown; flags?: { cheapest?: boolean } }> | undefined);
  return <div className="space-y-6">
    <PageHeader title={r.title} back={<div className="space-y-2"><Button variant="ghost" size="sm" asChild><Link href={listHref(`${buyerBase}/requests`)} onClick={restoreScrollOnNextNavigation} data-testid="back-to-list"><ArrowLeft className="size-4 rtl:rotate-180" aria-hidden />{t("nav.requests")}</Link></Button>{r.status !== "draft" && <RelatedRecords requestId={r.id} current="request" />}</div>} subtitle={<div className="flex flex-wrap items-center gap-2"><span className="num text-xs text-muted-foreground">{r.requestNo}</span><RequestOwnerTag orgId={r.buyerOrgId} /><ModeBadge mode={r.competitionMode} /><VisibilityBadge visibility={r.visibility} />{r.tender && <Tag tone="gold">{L("مناقصة", "Tender")}</Tag>}</div>} badge={deciding ? <Tag tone="amber">{L("بانتظار قرار المشتري", "Awaiting the buyer's decision")}</Tag> : <StatusBadge kind="request" status={r.status} />} actions={<>{r.buyerOrgId && <ShareLink path={`/company/requests/${r.id}`} text={`${r.requestNo} — ${r.title}`} label={L("شارك مع زميل", "Share with a colleague")} note={L("يفتح الرابط لأعضاء الشركة فقط.", "The link opens for members of the company only.")} testId="share-request" />}{canEdit && editable && <Button variant="outline" size="sm" asChild><Link href={`${buyerBase}/requests/${r.id}/edit`}><Pencil className="size-4" aria-hidden />{t("a.edit")}</Link></Button>}{canPublish && r.status === "draft" && <Button size="sm" asChild><Link href={`${buyerBase}/requests/${r.id}/edit?publish=1`} title={L("راجع الطلب واختر النشر أو إرساله لموافقة الشركة وفق سياسة الشركة.", "Review and publish or submit for organization approval under company policy.")}>{L("مراجعة ونشر", "Review & publish")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>}{canCancel && <Button variant="ghost" size="sm" onClick={() => { setReason(""); setReasonError(""); setCancelOpen(true); }}><X className="size-4" aria-hidden />{t("a.cancel")}</Button>}{r.buyerOrgId && canEdit && <SaveTemplateButton requestId={r.id} orgId={r.buyerOrgId} title={r.title} />}{repeatable ? <RepeatRequestButton id={r.id} canInvite={canInviteBack} /> : <Button variant="outline" size="sm" disabled={duplicate.isPending} onClick={() => duplicate.mutate({ id: r.id })}>{duplicate.isPending ? <Spinner /> : <Copy className="size-4" aria-hidden />}{L("نسخ كمسودة", "Copy as draft")}</Button>}</>} />
    <RequestNextStep decision={deciding ? { partial: Boolean(recovery.data?.partial) } : null} request={r} base={buyerBase} offers={offersForStep} sealed={Boolean(compare.data && "sealed" in compare.data && compare.data.sealed)} deadline={offersDeadline} serverOffsetMs={serverOffset} projects={projects} canEdit={canEdit} canPublish={canPublish} editable={editable} canInviteBack={canInviteBack} canAwardRest={remainingItemsCount > 0 && r.allowPartialAward && decide} openQuestions={showQuestions ? openQuestions : 0} onTab={(next) => { setTab(next); requestAnimationFrame(() => document.getElementById("request-tabs")?.scrollIntoView({ behavior: "smooth", block: "start" })); }} />
    <RequestJourney request={r} decision={deciding} offersCount={offersCount} base={buyerBase} projects={projects} />
    {r.status === "published" && offersCount === 0 && (noOfferAlertDue(r.publishedAt ?? null, r.quotesDeadline) || closesSoon) && <div data-testid="no-offers-help"><Note tone="warn" title={L("طرق تزيد فرص وصول العروض", "Ways to get more offers")}>
      <p>{matchedCount ? L("مرّ وقت على نشر طلبك دون أي عرض. ذكّرنا المزودين المطابقين، وهذه طرق تزيد فرص وصول العروض:", "Your request has been published for a while without an offer. We reminded the matching providers; these raise your chances:") : L("مرّ وقت على نشر طلبك دون أي عرض. هذه طرق تزيد فرص وصول العروض:", "Your request has been published for a while without an offer. These raise your chances:")}</p>
      <ul className="mt-2 list-disc space-y-1 ps-5 text-sm">
        {widerArea.data && matchedCount !== undefined && widerArea.data.count > matchedCount
          ? <li data-testid="no-offers-wider">{L("وسّع المنطقة: يصل طلبك إلى", "Widen the area: your request would reach")} <Num>{widerArea.data.count}</Num> {L("مزوداً في كل الإمارات بدل", "providers across all emirates instead of")} <Num>{matchedCount}</Num>.</li>
          : <li>{L("وسّع المنطقة أو اسمح بالتنفيذ عن بُعد إن أمكن.", "Widen the area, or allow remote delivery where possible.")}</li>}
        {r.visibility !== "public" && <li data-testid="no-offers-public">{L("طلبك يصل إلى المدعوّين فقط: اجعله عاماً ليصل إلى كل المزودين المطابقين.", "Your request reaches invited providers only: make it public so every matching provider sees it.")}</li>}
        <li>{L("اختر فئة أوسع إذا كانت الفئة الحالية دقيقة جداً.", "Choose a broader category if the current one is very narrow.")}</li>
        {r.attachments.length === 0 && <li data-testid="no-offers-photos">{L("أضف صوراً للعمل: الطلبات المصوّرة يسهل على المزودين تسعيرها.", "Add photos of the work: providers price pictured requests more easily.")}</li>}
        {r.budget && !r.budgetVisible && <li>{L("أظهر الميزانية للمزودين ليعرفوا حدود السعر.", "Show the budget to providers so they know the price range.")}</li>}
        <li>{L("مدّد موعد استقبال العروض، وأوضح تفاصيل العمل.", "Extend the offers deadline, and make the details of the work clearer.")}</li>
      </ul>
      {canExtend && <ExtendDeadline requestId={r.id} />}
      {canEdit && editable && <Button className="mt-3" size="sm" asChild><Link href={`${buyerBase}/requests/${r.id}/edit`}><Pencil className="size-4" aria-hidden />{L("تحسين الطلب", "Improve the request")}</Link></Button>}
    </Note></div>}
    {deciding && <AwardRecoveryPanel requestId={r.id} decide={decide} onCancel={() => { setReason(""); setReasonError(""); setCancelOpen(true); }} onOffers={() => setTab("offers")} onEndRemaining={() => setTab("offers")} />}
    {r.status === "closed" && offersCount === 0 && !deciding && <Note tone="warn" title={L("انتهت المهلة دون عروض", "No offers by the deadline")}>
      <p>{L("لم يرسل أي مزود عرضاً قبل الموعد. يمكنك تعديل الطلب وإعادة فتحه بموعد جديد، أو توسيع المنطقة أو الخدمة، أو نسخه كطلب جديد.", "No provider sent an offer before the deadline. You can edit the request and re-open it with a new deadline, widen the area or service, or copy it as a new request.")}</p>
      {canExtend && <ExtendDeadline requestId={r.id} reopen />}
      {canEdit && <Button className="mt-3" size="sm" asChild><Link href={`${buyerBase}/requests/${r.id}/edit`}><Pencil className="size-4" aria-hidden />{L("تعديل الطلب وإعادة فتحه", "Edit and re-open")}</Link></Button>}
    </Note>}
    {r.sourcingProjectId && (r.requestType === "service"
      ? <Note tone="privacy" title={L("تعاقد من الباطن لجزء من مشروعك", "Subcontract for part of your project")}>{L("يصل هذا الطلب لمزوّدي الخدمة الآخرين فقط، ولا يعرفون المشروع أو عميلك. تبقى أنت المسؤول أمام عميلك عن العمل كاملاً. ", "Only other service providers receive this request; they do not know the project or your client. You stay responsible to your client for the whole work. ")}<Link href={`/provider/projects/${r.sourcingProjectId}`} className="font-medium underline">{L("فتح المشروع", "Open project")}</Link></Note>
      : <Note tone="privacy" title={L("طلب مواد لمشروعك", "Materials request for your project")}>{L("هذا الطلب يصل إلى التجار والموردين فقط، ولا يعرفون المشروع أو العميل. ", "Only merchants & suppliers receive this request; they do not know the project or client. ")}<Link href={`/provider/projects/${r.sourcingProjectId}`} className="font-medium underline">{L("فتح المشروع", "Open project")}</Link></Note>)}
    {r.emergency && <Note tone="warn" title={L("طلب عاجل", "Urgent request")} data-testid="emergency-buyer">{L("وصل الطلب فوراً للمزوّدين المتاحين في إمارتك، والعروض تُغلق خلال ساعات.", "The request reached the available providers in your emirate at once; offers close within hours.")}</Note>}
    {r.packageId && <Note tone="success" title={L("طلب باقة بسعر ثابت", "Fixed-price package order")}>{L("طلبت هذه الباقة مباشرة من المزوّد بسعرها المعلن، فأُنشئ العقد والمشروع بلا مناقصة.", "You ordered this package directly at its listed price, so the contract and project were made without a tender.")}</Note>}
    {r.site && <div className="surface flex flex-wrap items-center justify-between gap-3 px-4 py-3" data-testid="request-site"><div><p className="text-xs text-muted-foreground">{L("الموقع", "Site")}</p><p className="font-medium">{r.site.name}</p></div><SiteFacts kind={r.siteInfo?.kind} details={r.siteInfo?.details as SiteDetails | undefined} /><Button size="sm" variant="ghost" asChild><Link href="/app/sites">{L("مواقعي", "My sites")}</Link></Button></div>}
    {own && !r.buyerOrgId && <GroupPanel request={r} />}
    {canEdit && !r.tender && r.competitionMode !== "auction" && ["draft", "published"].includes(r.status) && <VisitSlotsEditor requestId={r.id} editable={canEdit && ["draft", "published"].includes(r.status)} />}
    {matchEligible && (
      <div className="surface space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {r.status === "published" ? <CheckCircle2 className="size-4 text-teal" aria-hidden /> : <EyeOff className="size-4 text-amber-600 dark:text-amber-400" aria-hidden />}
            <p className="text-sm font-semibold">{L("شفافية المطابقة وحالة الظهور للمزودين", "Matching transparency & provider visibility")}</p>
          </div>
          <Tag tone={r.status === "published" ? (matchedCount === 0 ? "amber" : "green") : "neutral"}>
            {r.status === "draft"
              ? L("مسودة — غير ظاهرة للمزودين", "Draft — hidden from providers")
              : r.status === "pending_approval"
                ? L("بانتظار اعتماد الشركة", "Awaiting org approval")
                : matchedCount === 0
                  ? L("منشور — بلا مزودين مطابقين حالياً", "Published — 0 matched providers")
                  : L("منشور وظاهر للمزودين المؤهلين", "Published & visible to eligible providers")}
          </Tag>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-border bg-muted/25 px-3 py-2.5">
            <p className="text-xs text-muted-foreground">{L("المزودون المؤهلون المطابقون", "Eligible matched providers")}</p>
            <p className="mt-1 flex items-center gap-1.5 text-lg font-bold">
              <Users className="size-4 text-teal" aria-hidden />
              {matching.isLoading ? <Spinner /> : <Num>{matchedCount ?? "—"}</Num>}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{L("عدد مجهول الهوية (موثقون ونشطون في نفس الفئة والإمارة)", "Anonymous count (verified & active in same category & emirate)")}</p>
          </div>
          <div className="rounded-lg border border-border bg-muted/25 px-3 py-2.5">
            <p className="text-xs text-muted-foreground">{L("العروض المستلمة", "Offers received")}</p>
            <p className="num mt-1 text-lg font-bold">{offersCount ?? 0}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{L("تصل إشعارات فورية فور تقديم أي عرض جديد", "Instant alerts arrive whenever a new offer is submitted")}</p>
          </div>
          <div className="rounded-lg border border-border bg-muted/25 px-3 py-2.5">
            <p className="text-xs text-muted-foreground">{L("نطاق الظهور", "Visibility scope")}</p>
            <p className="mt-1 text-sm font-semibold">{t(`vis.${r.visibility}`)}</p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{t(`exec.${r.executionMode}`)}</p>
          </div>
        </div>
        {r.status === "draft" && (
          <Note tone="warn" title={L("هذا الطلب ما زال مسودة ولم يظهر لأي مزود بعد", "This request is still a draft and not visible to any provider")}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{L("المسودات خاصة بك فقط. اضغط «مراجعة ونشر» لإتاحة الطلب للمزودين المؤهلين.", "Drafts are private to you. Click 'Review & publish' to make the request visible to eligible providers.")}</span>
              {canPublish && <Button size="sm" asChild><Link href={`${buyerBase}/requests/${r.id}/edit?publish=1`}>{L("مراجعة ونشر الآن", "Review & publish now")}<ArrowRight className="size-4 rtl:rotate-180" aria-hidden /></Link></Button>}
            </div>
          </Note>
        )}
        {matchedCount === 0 && !matching.isLoading && (
          <Note tone="warn" title={L("لا يوجد حالياً مزود موثق مطابق لهذه الفئة والإمارة", "No verified provider currently matches this category and emirate")}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="inline-flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />{L("يمكنك تعديل الفئة إلى تصنيف أوسع أو تغيير الإمارة أو طريقة التنفيذ لزيادة فرص وصول العروض.", "You can adjust the category to a broader one, or change the emirate or delivery mode to receive offers.")}</span>
              {canEdit && editable && <Button variant="outline" size="sm" asChild><Link href={`${buyerBase}/requests/${r.id}/edit`}><Pencil className="size-4" aria-hidden />{L("تعديل الفئة أو الإمارة", "Edit category or emirate")}</Link></Button>}
            </div>
          </Note>
        )}
      </div>
    )}
    {r.status === "pending_approval" && <Note tone="warn" title={L("الطلب بانتظار موافقة الشركة", "Awaiting organization approval")}>{L("تحتاج شركتك إلى اعتماد الطلب قبل النشر. راجع تبويب الموافقات لمعرفة خطوات الموافقة، أو تواصل مع مالك الشركة إذا لم يكن لديك وصول للاعتماد.", "Your organization requires approval before publication. Check the approvals tab for steps, or contact the company owner if you cannot access approval decisions.")}</Note>}
    {awarded && <RevealIdentities requestId={r.id} awards={awards.data} />}
    {awards.error && <ErrorState error={awards.error} onRetry={() => void awards.refetch()} />}
    {r.cancelledReason && <Note tone="warn" title={L("سبب الإلغاء", "Cancellation reason")}>{r.cancelledReason}</Note>}
    <Tabs id="request-tabs" value={tab} onValueChange={setTab} dir={locale === "ar" ? "rtl" : "ltr"}><div className="scroll-x pb-1"><TabsList className="w-max min-w-full justify-start"><TabsTrigger value="overview">{L("نظرة عامة", "Overview")}</TabsTrigger>{showTender && <TabsTrigger value="tender" data-testid="tab-tender">{L("المناقصة", "Tender")}</TabsTrigger>}<TabsTrigger value="offers">{t("nav.offers")}{offersCount != null && <span className="num text-xs">({offersCount})</span>}</TabsTrigger>{showQuestions && <TabsTrigger value="questions" data-testid="tab-questions">{L("الأسئلة", "Questions")}{openQuestions > 0 && <span className="num rounded-full bg-amber-500 px-1.5 text-xs text-white">{openQuestions}</span>}</TabsTrigger>}<TabsTrigger value="timeline">{L("الخط الزمني", "Timeline")}</TabsTrigger>{showApprovals && <TabsTrigger value="approvals">{L("الموافقات", "Approvals")}</TabsTrigger>}</TabsList></div>
      <TabsContent value="overview" className="mt-4"><OverviewPanel request={r} categories={catalog.data} regions={regions.data} canEdit={canEdit} base={buyerBase} /></TabsContent>
      {showTender && <TabsContent value="tender" className="mt-4"><TenderPanel request={r} /></TabsContent>}
      <TabsContent value="offers" className="mt-4">{tenderLocked ? <Note tone="privacy" title={L("عروض المناقصة محمية", "Tender offers are protected")}><p>{L("أفصح عن تعارض المصالح في تبويب «المناقصة» (أو اطلب إضافتك للجنة التقييم) لترى العروض.", "Declare conflicts of interest in the «Tender» tab (or ask to join the evaluation committee) to see the offers.")}</p><Button className="mt-2" size="sm" variant="outline" onClick={() => setTab("tender")}>{L("فتح المناقصة", "Open the tender")}</Button></Note> : <div className="space-y-5">{r.auction && <div className="space-y-4" data-testid="offers-auction"><PrivacyNote>{L("أنت ترى ترتيب المزايدات وأسماء مستعارة فقط. تتحقق المنصة من وقت المزايدة والحد الأدنى للتحسين والتمديد التلقائي. انتهاء المزاد لا يعني ترسية تلقائية.", "You see ranked bids and anonymous aliases only. The platform enforces bid timing, minimum decrements and automatic extensions. Auction expiry does not award automatically.")}</PrivacyNote><Note>{auctionExpired ? L("انتهى المزاد. القرار لك: افتح العروض واختر عرضاً صالحاً للترسية، أو اختر عدم الترسية وفق مسار دورة الحياة. لا تُرسّ المنصة تلقائياً.", "The auction has ended. The decision is yours: open Offers and select an eligible offer to award, or choose no award through the lifecycle. The platform awards nothing automatically.") : L("المزاد جارٍ وفق قواعد الطلب. قارن العروض أثناء المنافسة، لكن الترسية لا تتاح قبل انتهاء المزاد وفق توقيت المنصة.", "The auction is running under the request rules. You can compare offers during competition, but awarding is unavailable until the platform-authoritative end time.")}</Note>{auction.error && <ErrorState error={auction.error} onRetry={() => void auction.refetch()} />}<AuctionRoom requestId={r.id} /></div>}<OffersPanel request={r} canDecide={decide} auctionExpired={auctionExpired} /></div>}</TabsContent>
      {showQuestions && <TabsContent value="questions" className="mt-4"><RequestQuestions requestId={r.id} /></TabsContent>}
      <TabsContent value="timeline" className="mt-4"><TimelinePanel request={r} awards={awards.data} approvals={scopedApprovals} /></TabsContent>
      {showApprovals && <TabsContent value="approvals" className="mt-4"><ApprovalsPanel request={r} me={me.data ? { id: me.data.user.id, memberships: me.data.memberships.map((m) => ({ orgId: m.orgId, role: m.role })) } : undefined} /></TabsContent>}
    </Tabs>
    <ConfirmDialog open={cancelOpen} onOpenChange={(open) => { if (!open && !cancel.isPending) setCancelOpen(false); }} pending={cancel.isPending} destructive title={L("إلغاء الطلب؟", "Cancel request?")} description={L("يوقف الطلب استقبال العروض ويُسجّل سبب الإلغاء. لا يمكن استعادة الطلب الملغى من خلال هذا المسار.", "This stops the request receiving offers and records the reason. A cancelled request cannot be restored through this action.")} confirmLabel={L("تأكيد الإلغاء", "Confirm cancellation")} onConfirm={() => { if (reason.trim().length < 3 || reason.trim().length > 400) { setReasonError(L("اكتب سبباً من 3 إلى 400 حرف.", "Write a reason of 3–400 characters.")); return; } cancel.mutate({ id: r.id, reason: reason.trim() }); }} confirmDisabled={cancel.isPending}><Field label={L("سبب الإلغاء", "Cancellation reason")} required error={reasonError}><Textarea value={reason} onChange={(e) => { setReason(e.target.value); setReasonError(""); }} maxLength={400} rows={4} disabled={cancel.isPending} /></Field></ConfirmDialog>
  </div>;
}
