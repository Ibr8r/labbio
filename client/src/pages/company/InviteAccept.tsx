import { useParams, useLocation } from "wouter";
import { toast } from "sonner";
import { ArrowRight, LogIn, MailCheck, MailX } from "lucide-react";
import { startLogin } from "@/const";
import { useI18n } from "@/i18n";
import { useMe } from "@/lib/me";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, KV, Note, PageHeader, PageSkeleton, Section, Spinner, Tag } from "@/components/app/ui";
import { roleLabel } from "./_shared";

export default function InviteAccept() {
  const { L, t, locale } = useI18n();
  const params = useParams<{ token: string }>();
  const token = params.token ?? "";
  const [, nav] = useLocation();
  const auth = trpc.auth.me.useQuery(undefined, { retry: false, staleTime: 15_000 });
  const me = useMe();
  const signedIn = Boolean(auth.data);
  const invite = trpc.org.inviteInfo.useQuery({ token }, { enabled: signedIn && token.length >= 10 && token.length <= 200, retry: false });
  const utils = trpc.useUtils();
  const accept = trpc.org.acceptInvite.useMutation({ onError: (e) => toast.error(errMsg(e, t)) });
  const mismatch = Boolean(invite.data?.email && auth.data?.email && invite.data.email.toLowerCase() !== auth.data.email.toLowerCase());
  async function acceptInvite() {
    if (accept.isPending || mismatch) return;
    try {
      const result = await accept.mutateAsync({ token });
      await utils.me.bootstrap.invalidate();
      await utils.org.get.invalidate({ orgId: result.orgId });
      await utils.org.members.invalidate();
      toast.success(L("تم قبول الدعوة. أنت الآن عضو في المنظمة.", "Invitation accepted. You are now a member of the organization."));
      nav(`/company?org=${encodeURIComponent(result.orgId)}`);
    } catch { /* mutation onError reports the server error */ }
  }
  function signIn() {
    try { startLogin(); } catch (e) { toast.error(errMsg(e, t)); }
  }
  const typeLabel = invite.data?.orgType === "buyer_company" ? L("منظمة مشترية", "Buyer organization") : invite.data?.orgType === "supplier" ? L("مورد", "Supplier") : L("منظمة مزودة", "Provider organization");
  return <div className="mx-auto max-w-2xl py-6 sm:py-12">
    <PageHeader title={L("دعوة للانضمام إلى منظمة", "Join an organization")} subtitle={L("راجع المنظمة والدور قبل قبول الدعوة.", "Review the organization and role before accepting.")} />
    {auth.isLoading ? <PageSkeleton /> : auth.error ? <ErrorState error={auth.error} onRetry={() => void auth.refetch()} /> : !signedIn ? <Section>
      <EmptyState icon={<LogIn className="size-6" />} title={L("تحتاج إلى حساب أولاً", "You need an account first")} hint={L("سجّل الدخول إلى labbio بالبريد الإلكتروني الذي وصلته الدعوة. بعد تسجيل الدخول، افتح رابط الدعوة مجدداً لقبولها.", "Sign in to labbio using the email address that received the invitation. After signing in, reopen this invitation link to accept it.")} action={<Button onClick={signIn}><LogIn className="size-4" aria-hidden />{t("nav.login")}</Button>} />
      <Note tone="warn" className="mt-5">{L("تسجيل الدخول عبر Manus في هذه النسخة. بريد الدعوة يجب أن يطابق بريد حسابك؛ لا يمكن قبول دعوة شخص آخر.", "This build uses Manus sign-in. Your account email must match the invitation; you cannot accept someone else’s invitation.")}</Note>
      <Button variant="outline" className="mt-5 w-full" onClick={() => nav("/app")}>{L("العودة إلى مساحة المشتري", "Return to buyer workspace")}<ArrowRight className="size-4 rtl:rotate-180" /></Button>
    </Section> : me.isLoading ? <PageSkeleton /> : me.error ? <ErrorState error={me.error} onRetry={() => void me.refetch()} /> : !token || token.length < 10 || token.length > 200 ? <EmptyState icon={<MailX className="size-6" />} title={L("رابط الدعوة غير صالح", "Invalid invitation link")} hint={L("اطلب من مالك المنظمة إرسال رابط دعوة صالح.", "Ask the organization owner to share a valid invitation link.")} action={<Button variant="outline" onClick={() => nav("/app")}>{t("nav.dashboard")}</Button>} /> : invite.isLoading ? <PageSkeleton /> : invite.error ? <ErrorState error={invite.error} onRetry={() => void invite.refetch()} /> : !invite.data ? <Section><EmptyState icon={<MailX className="size-6" />} title={L("الدعوة غير متاحة", "Invitation unavailable")} hint={L("قد تكون الدعوة منتهية أو ملغاة أو مقبولة مسبقاً. يكتفي الخادم بإرجاع دعوة معلّقة غير منتهية، لذلك لا نستطيع تحديد السبب. اطلب من المنظمة رابطاً جديداً.", "The invitation may be expired, revoked or already accepted. The server returns only pending, unexpired invitations, so the exact reason is unavailable. Ask the organization for a new link.")} /><Button variant="outline" className="mt-5 w-full" onClick={() => nav("/app")}>{L("العودة إلى مساحة المشتري", "Return to buyer workspace")}</Button></Section> : <Section title={L("راجع تفاصيل الدعوة", "Review invitation details")}><div className="mb-5 flex items-center gap-3 rounded-lg bg-accent/60 p-4"><MailCheck className="size-8 shrink-0 text-teal" aria-hidden /><div><p className="font-semibold">{invite.data.orgName}</p><p className="mt-1 text-xs text-muted-foreground">{typeLabel}</p></div></div><KV items={[
      { k: L("المنظمة", "Organization"), v: invite.data.orgName },
      { k: L("النوع", "Type"), v: typeLabel },
      { k: L("دورك المقترح", "Your proposed role"), v: <Tag tone="teal">{roleLabel(invite.data.role, L)}</Tag> },
      { k: L("البريد المدعو", "Invited email"), v: <span dir="ltr" className="inline-block text-start break-all">{invite.data.email}</span> },
      { k: L("تنتهي الدعوة", "Expires"), v: fmtDateTime(invite.data.expiresAt, locale) },
    ]} />{mismatch ? <Note tone="warn" className="mt-5">{L("هذه الدعوة صادرة لبريد مختلف عن بريد حسابك. سجّل الدخول بالحساب الصحيح أو اطلب دعوة للبريد الحالي. لا يمكنك قبولها من هذا الحساب.", "This invitation was issued to a different email from your account. Sign in with the correct account or request an invitation for your current email. You cannot accept it from this account.")}</Note> : <Note className="mt-5">{L("قبول الدعوة يمنحك دور العضو المقترح داخل المنظمة فقط. لا يوثّق حسابك كمزود أو يمنحك صلاحية تقديم العروض. إرسال البريد غير مهيأ؛ تصل الدعوة برابط يدوي.", "Accepting grants only the proposed organization role. It does not verify your account as a provider or authorize quoting. Email sending is not configured; invitations are shared by link.")}</Note>}<div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"><Button variant="outline" disabled={accept.isPending} onClick={() => nav("/app")}>{L("رفض والعودة إلى مساحة المشتري", "Decline and return to buyer workspace")}</Button><Button disabled={accept.isPending || mismatch || !auth.data} title={mismatch ? L("دعوة صادرة لبريد مختلف", "Invitation issued to a different email") : undefined} onClick={() => void acceptInvite()}>{accept.isPending ? <Spinner /> : <MailCheck className="size-4" aria-hidden />}{L("قبول الدعوة", "Accept invitation")}</Button></div><p className="mt-3 text-xs text-muted-foreground">{L("رفض الرابط لا يغيّر حالة الدعوة في الخادم؛ تبقى معلّقة حتى انتهائها أو إلغائها من المنظمة.", "Leaving the link does not change the server’s invitation status. It remains pending until expiry or revocation by the organization.")}</p></Section>}
  </div>;
}
