import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Eye, ClipboardList, KeyRound, LogIn, LogOut, PenLine, ShieldAlert, UserPlus, type LucideIcon } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { startViewAs } from "@/lib/viewAs";
import { ReasonDialog, useCan } from "./_shared";
import { StaffNotes } from "./StaffNotes";
import { parseUserAgent } from "@shared/userAgent";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ErrorState, RefNo, Spinner } from "@/components/app/ui";

type Ev = { at: Date; kind: "audit" | "staff" | "session" | "request" | "quote" | "joined"; action: string; ref?: string | null; title?: string | null; detail?: string | null; link?: string | null; byStaff?: boolean };

const ICON: Record<Ev["kind"], LucideIcon> = { audit: KeyRound, staff: ShieldAlert, session: LogIn, request: ClipboardList, quote: PenLine, joined: UserPlus };

/** Readable names for the actions staff look for most; anything else shows its technical name. */
function actionLabel(e: Ev, L: (ar: string, en: string) => string): string {
  const a = e.action;
  const known: Record<string, [string, string]> = {
    "session.start": ["دخول من جهاز", "Signed in on a device"],
    "session.end.logout": ["تسجيل خروج", "Signed out"],
    "session.end.revoked": ["أُخرج جهاز من «الأجهزة المسجّلة»", "A device was signed out"],
    "session.end.revoked_others": ["أُخرجت الأجهزة الأخرى", "Other devices signed out"],
    "session.end.account_closed": ["أُغلقت الجلسة مع إيقاف الحساب", "Session closed with the account"],
    "request.published": ["نشر طلباً", "Published a request"],
    "quote.submitted": ["أرسل عرضاً", "Sent an offer"],
    "user.joined": ["أنشأ الحساب", "Joined"],
    "terms.accept": ["وافق على الشروط وسياسة الخصوصية", "Accepted the terms and privacy policy"],
    "auth.reauth": ["أكّد هويته قبل خطوة حساسة", "Confirmed it was them before a sensitive step"],
    "provider.busy.on": ["فعّل وضع «مشغول»", "Turned busy mode on"],
    "provider.busy.off": ["أنهى وضع «مشغول»", "Turned busy mode off"],
    "org.member.updateRole": ["غيّر دور عضو في الشركة", "Changed a member's company role"],
    "org.member.remove": ["أزال عضواً من الشركة", "Removed a company member"],
    "account.data_export": ["نزّل نسخة من بياناته", "Downloaded their data"],
    "account.deletion_requested": ["طلب حذف الحساب", "Asked to delete the account"],
    "account.deletion_cancelled": ["ألغى طلب الحذف", "Cancelled the deletion request"],
    "user.accountLimits": ["غيّرت الإدارة حدود الحسابات", "Staff changed the account limits"],
    "user.status": ["غيّرت الإدارة حالة الحساب", "Staff changed the account status"],
    "account.suspend": ["أوقفت الإدارة أحد حساباته", "Staff stopped one of the accounts"],
    "account.reactivate": ["أعادت الإدارة تفعيل أحد حساباته", "Staff reactivated one of the accounts"],
  };
  const k = known[a];
  if (k) return L(k[0], k[1]);
  return a;
}

/** Back-to-back sign-ins from the same device read as one line ("×12"), so the actions stay visible. */
function groupRows(rows: Ev[]): Array<{ e: Ev; count: number; from: Date | null }> {
  const out: Array<{ e: Ev; count: number; from: Date | null }> = [];
  for (const e of rows) {
    const last = out[out.length - 1];
    if (last && e.action === "session.start" && last.e.action === "session.start" && last.e.title === e.title && last.e.detail === e.detail) {
      last.count++; last.from = e.at;
    } else out.push({ e, count: 1, from: null });
  }
  return out;
}

/** One person's activity, newest first, with "older" paging. Read-only. */
export function UserTimelineDialog({ userId, name, onClose }: { userId: number; name: string | null; onClose: () => void }) {
  const { L, locale } = useI18n();
  const [before, setBefore] = useState<Date | undefined>(undefined);
  const [rows, setRows] = useState<Ev[]>([]);
  const q = trpc.admin.userTimeline.useQuery({ userId, before });
  const canViewAs = useCan("users.manage");
  useEffect(() => {
    if (!q.data) return;
    setRows((prev) => (before ? [...prev, ...(q.data.items as Ev[])] : (q.data.items as Ev[])));
  }, [q.data, before]);

  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl" data-testid="user-timeline">
        <DialogHeader>
          <DialogTitle>{L("سجل النشاط", "Activity timeline")}</DialogTitle>
          <DialogDescription>{name ?? "—"}{q.data?.user.accountNo && <> · <RefNo no={q.data.user.accountNo} /></>} · {L("للقراءة فقط، وعناوين IP مخفية جزئياً.", "Read-only; IP addresses stay partly hidden.")}</DialogDescription>
        </DialogHeader>
        {q.isLoading && !rows.length ? <Spinner /> : q.error ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <ol className="relative space-y-0 border-s border-border ps-5">
            {groupRows(rows).map(({ e, count, from }, i) => {
              const I = e.kind === "session" && e.action !== "session.start" ? LogOut : ICON[e.kind];
              const device = e.kind === "session" ? (() => { const v = parseUserAgent(e.title); return [v.browser, v.os].filter(Boolean).join(" · ") || "—"; })() : null;
              return (
                <li key={`${e.kind}-${e.action}-${new Date(e.at).getTime()}-${i}`} className="relative py-2.5" data-testid="timeline-row">
                  <span className={`absolute -start-[29px] top-3 grid size-6 place-items-center rounded-full border border-border ${e.byStaff ? "bg-[var(--st-warn-bg)] text-[var(--st-warn-fg)]" : "bg-card text-muted-foreground"}`}><I className="size-3.5" aria-hidden /></span>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className="text-sm font-medium">{actionLabel(e, L)}{count > 1 && <span className="num ms-1.5 rounded bg-muted px-1.5 text-xs font-normal text-muted-foreground" data-testid="timeline-count">×{count}</span>}{e.byStaff && <span className="ms-2 text-xs font-normal text-[var(--st-warn-fg)]">{L("من الإدارة", "by staff")}{e.title ? ` · ${e.title}` : ""}</span>}</p>
                    <time className="num shrink-0 text-xs text-muted-foreground" dateTime={new Date(e.at).toISOString()}>{count > 1 && from ? `${fmtDate(from, locale, true)} – ` : ""}{fmtDate(e.at, locale, true)}</time>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {e.kind === "request" || e.kind === "quote" ? <>{e.ref && <RefNo no={e.ref} />} {e.title}</> : null}
                    {e.kind === "session" ? <>{device}{e.detail ? ` · ${e.detail}` : ""}</> : null}
                    {e.kind === "audit" ? <>{e.title}{e.ref ? ` · ${e.ref}` : ""}</> : null}
                    {e.detail && (e.kind === "audit" || e.kind === "staff") ? <span className="block">{L("السبب", "Reason")}: {e.detail}</span> : null}
                  </p>
                </li>
              );
            })}
            {!rows.length && <li className="py-4 text-sm text-muted-foreground">{L("لا نشاط مسجّل بعد.", "No activity yet.")}</li>}
          </ol>
        )}
        <div className="border-t pt-4"><StaffNotes entityType="user" entityId={String(userId)} compact /></div>
        <DialogFooter className="gap-2">
          {canViewAs && <ViewAsButton userId={userId} name={name} accountNo={q.data?.user.accountNo ?? null} />}
          {q.data?.nextBefore && <Button variant="outline" disabled={q.isFetching} onClick={() => setBefore(new Date(q.data!.nextBefore!))} data-testid="timeline-older">{L("أقدم", "Older")}</Button>}
          <Button variant="ghost" onClick={onClose}>{L("إغلاق", "Close")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Read-only «view as»: asks why (audited), then opens the platform as this person sees it, in this tab only. */
function ViewAsButton({ userId, name, accountNo }: { userId: number; name: string | null; accountNo: string | null }) {
  const { t, L } = useI18n();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const m = trpc.adminTools.startViewAs.useMutation({
    onSuccess: (r) => startViewAs({ userId: r.userId, name: r.name, accountNo: r.accountNo }),
    onError: (e) => toast.error(errMsg(e, t)),
  });
  return <>
    <Button variant="outline" onClick={() => setOpen(true)} data-testid="view-as-start"><Eye className="size-4" />{L("عرض كأنني هذا المستخدم", "View as this user")}</Button>
    <ReasonDialog
      open={open} onOpenChange={setOpen}
      title={L(`عرض المنصة كما يراها ${name ?? accountNo ?? ""}`, `View the platform as ${name ?? accountNo ?? ""}`)}
      description={L("للقراءة فقط: ترى ما يراه المستخدم ولا يمكنك حفظ أي تغيير. يُسجَّل في التدقيق مع السبب.", "Read only: you see what they see and cannot save anything. Recorded in the audit log with the reason.")}
      confirmLabel={L("بدء العرض", "Start viewing")}
      pending={m.isPending}
      reason={reason} setReason={setReason}
      onConfirm={() => m.mutate({ userId, reason: reason.trim() })}
    />
  </>;
}
