import { useState } from "react";
import { toast } from "sonner";
import { CalendarClock, UserRoundCheck } from "lucide-react";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Note, Section, SimpleSelect, Tag } from "@/components/app/ui";
import { orgCan, roleLabel, type MemberRow } from "./_shared";

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const APPROVER_ROLES = ["owner", "manager", "approver"];

/**
 * «Stand-in while away»: an approver on leave names a colleague who decides their approval steps between two dates.
 * Owners and managers can set one for anyone. The server checks roles, dates and overlaps.
 */
export function StandIns({ orgId, role, myUserId, members }: { orgId: string; role: string; myUserId?: number; members: MemberRow[] }) {
  const { L, locale } = useI18n();
  const utils = trpc.useUtils();
  const list = trpc.delegation.list.useQuery({ orgId }, { enabled: Boolean(orgId) });
  const manager = orgCan(role, "policy");
  const approvers = members.filter((m) => m.status === "active" && m.userId && APPROVER_ROLES.includes(m.role));
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<string>(String(myUserId ?? ""));
  const [to, setTo] = useState("");
  const [start, setStart] = useState(ymd(new Date()));
  const [end, setEnd] = useState(ymd(new Date(Date.now() + 7 * 86_400_000)));
  const [reason, setReason] = useState("");
  const refresh = () => { void utils.delegation.list.invalidate({ orgId }); void utils.org.myApprovals.invalidate({ orgId }); void utils.pending.list.invalidate(); };
  const save = trpc.delegation.set.useMutation({
    onSuccess: () => { toast.success(L("حُفظ البديل، ووصله إشعار", "Stand-in saved and notified")); setOpen(false); setTo(""); setReason(""); refresh(); },
    onError: (e) => toast.error(errMsg(e)),
  });
  const cancel = trpc.delegation.cancel.useMutation({ onSuccess: () => { toast.success(L("انتهى التفويض", "Stand-in ended")); refresh(); }, onError: (e) => toast.error(errMsg(e)) });
  const canApprove = APPROVER_ROLES.includes(role);
  if (!canApprove && !manager) return null;
  const fromId = manager ? Number(from || myUserId) : myUserId;
  const nameOf = (m: MemberRow) => m.name ?? m.email ?? "—";
  const submit = () => {
    const [ys, ms, ds] = start.split("-").map(Number); const [ye, me, de] = end.split("-").map(Number);
    save.mutate({ orgId, fromUserId: fromId, toUserId: Number(to), startsAt: new Date(ys, ms - 1, ds, 0, 0), endsAt: new Date(ye, me - 1, de, 23, 59), reason: reason || undefined });
  };
  const rows = (list.data ?? []).filter((r) => r.state === "active" || r.state === "scheduled" || r.state === "ended").slice(0, 8);
  const stateTag = (st: string) => st === "active" ? <Tag tone="green">{L("سارٍ الآن", "In force")}</Tag> : st === "scheduled" ? <Tag tone="blue">{L("مجدول", "Scheduled")}</Tag> : <Tag>{L("انتهى", "Ended")}</Tag>;

  return (
    <Section className="mt-6" title={L("البديل وقت الغياب", "Stand-in while away")} description={L("إذا كنت بإجازة أو مسافراً، اختر زميلاً يقرّر موافقاتك بين تاريخين، فلا تتعطّل الطلبات بانتظارك. كل قرار يُسجَّل باسمه ونيابة عنك.", "On leave or travelling? Pick a colleague to decide your approvals between two dates so requests don't wait for you. Each decision is recorded in their name, on your behalf.")}
      actions={!open ? <Button size="sm" variant="outline" onClick={() => setOpen(true)} data-testid="standin-open"><UserRoundCheck className="size-4" aria-hidden />{L("تعيين بديل", "Set a stand-in")}</Button> : undefined}>
      {open && (
        <div className="mb-4 grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2" data-testid="standin-form">
          {manager && (
            <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("الغائب", "Away")}</span>
              <SimpleSelect ariaLabel={L("الغائب", "Away")} value={from} onChange={setFrom} options={approvers.map((m) => ({ value: String(m.userId), label: `${nameOf(m)} · ${roleLabel(m.role, L)}` }))} />
            </label>
          )}
          <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("البديل", "Stand-in")}</span>
            <SimpleSelect ariaLabel={L("البديل", "Stand-in")} value={to} onChange={setTo} placeholder={L("اختر زميلاً", "Choose a colleague")}
              options={approvers.filter((m) => m.userId !== fromId).map((m) => ({ value: String(m.userId), label: `${nameOf(m)} · ${roleLabel(m.role, L)}` }))} />
          </label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("من", "From")}</span>
            <Input type="date" value={start} min={ymd(new Date())} onChange={(e) => setStart(e.target.value)} data-testid="standin-start" /></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted-foreground">{L("حتى نهاية يوم", "Until the end of")}</span>
            <Input type="date" value={end} min={start} max={ymd(new Date(Date.now() + 89 * 86_400_000))} onChange={(e) => setEnd(e.target.value)} data-testid="standin-end" /></label>
          <label className="text-sm sm:col-span-2"><span className="mb-1 block text-xs text-muted-foreground">{L("السبب (اختياري)", "Reason (optional)")}</span>
            <Input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder={L("إجازة سنوية", "Annual leave")} /></label>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            <Button size="sm" disabled={!to || save.isPending} onClick={submit} data-testid="standin-save">{L("حفظ", "Save")}</Button>
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>{L("إلغاء", "Cancel")}</Button>
          </div>
          {!approvers.some((m) => m.userId !== fromId) && <Note tone="warn" className="sm:col-span-2">{L("لا يوجد زميل آخر يملك صلاحية الموافقة. ادعُ معتمداً أو مديراً من «الفريق» أولاً.", "No other colleague can approve. Invite an approver or manager from Team first.")}</Note>}
        </div>
      )}
      {rows.length ? (
        <ul className="divide-y divide-border" data-testid="standin-list">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-sm"><span className="font-medium">{r.toName ?? "—"}</span> {L("بدلاً من", "stands in for")} <span className="font-medium">{r.fromName ?? "—"}</span> {stateTag(r.state)}</p>
                <p className="text-xs text-muted-foreground"><CalendarClock className="me-1 inline size-3.5" aria-hidden />{fmtDate(r.startsAt, locale)} – {fmtDate(r.endsAt, locale)}{r.reason ? ` · ${r.reason}` : ""}</p>
              </div>
              {r.canCancel && <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate({ id: r.id })} data-testid="standin-end-now">{r.state === "scheduled" ? L("إلغاء", "Cancel") : L("إنهاء الآن", "End now")}</Button>}
            </li>
          ))}
        </ul>
      ) : !open ? <p className="text-sm text-muted-foreground">{L("لا يوجد بديل معيّن.", "No stand-in set.")}</p> : null}
    </Section>
  );
}
