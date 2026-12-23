import { useState } from "react";
import { Link } from "wouter";
import { toast } from "sonner";
import { useI18n } from "@/i18n";
import { trpc } from "@/lib/trpc";
import { errMsg, fmtDateTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/app/DataTable";
import { Money, Note, Num, Section, SimpleSelect, Tag } from "@/components/app/ui";
import type { Outputs } from "../shared/common";
import { ReasonDialog } from "./_shared";

type Row = Outputs["auction"]["withdrawals"][number];
const STATUSES = ["requested", "approved", "rejected", "all"] as const;

/**
 * Staff review of bid withdrawal requests in reverse auctions (platform rules in the terms).
 * Approval takes the bid out of the ranking; after the close (before award) it is an exception with a written justification.
 */
export function AuctionWithdrawals() {
  const { t, L, locale } = useI18n();
  const utils = trpc.useUtils();
  const [status, setStatus] = useState<(typeof STATUSES)[number]>("requested");
  const q = trpc.auction.withdrawals.useQuery({ status });
  const [deciding, setDeciding] = useState<{ row: Row; approve: boolean } | null>(null);
  const [note, setNote] = useState("");
  const m = trpc.auction.decideWithdrawal.useMutation({
    onSuccess: (r) => { toast.success(r.status === "approved" ? L("اعتُمد السحب وأُعيد احتساب الترتيب وأُبلغ الطرفان.", "Withdrawal approved; ranking recomputed and both sides told.") : L("رُفض الطلب وأُبلغ الطرفان.", "Request rejected; both sides told.")); setDeciding(null); setNote(""); void utils.auction.withdrawals.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  const phaseLabel = (p: Row["phaseNow"]) => ({ running: L("المزاد مفتوح", "Auction open"), after_close: L("بعد الإغلاق، قبل الترسية", "Closed, not awarded"), awarded: L("رُسي", "Awarded"), cancelled: L("ملغى", "Cancelled"), scheduled: L("لم يبدأ", "Not started") }[p]);
  const statusLabel = (s: Row["status"]) => ({ requested: L("بانتظار المراجعة", "Awaiting review"), approved: L("معتمد", "Approved"), rejected: L("مرفوض", "Rejected") }[s]);
  const columns: Column<Row>[] = [
    { key: "auction", header: L("المزاد", "Auction"), cell: (r) => <div className="space-y-1"><Link className="font-semibold text-teal" href={`/admin/requests?q=${encodeURIComponent(r.requestNo)}`}><span dir="ltr">{r.auctionNo ?? r.requestNo}</span></Link><p className="max-w-[16rem] truncate text-xs text-muted-foreground">{r.title}</p></div>, searchValue: (r) => `${r.auctionNo ?? ""} ${r.requestNo} ${r.title}` },
    { key: "provider", header: L("المزوّد", "Provider"), cell: (r) => <>{L(`مقدم خدمة ${r.alias ?? "?"}`, `Provider ${r.alias ?? "?"}`)} <span className="text-xs text-muted-foreground">#<Num>{r.providerUserId}</Num></span></>, searchValue: (r) => `${r.alias ?? ""} ${r.providerUserId}` },
    { key: "bid", header: L("المزايدة / الترتيب", "Bid / rank"), cell: (r) => <div><Money value={r.bidAmount} currency={r.currency} /><p className="text-xs text-muted-foreground">{r.rank != null ? <>#<Num>{r.rank}</Num></> : L("خارج الترتيب", "Out of ranking")}</p></div>, sortValue: (r) => Number(r.bidAmount) },
    { key: "reason", header: L("السبب", "Reason"), cell: (r) => <p className="max-w-[22rem] whitespace-pre-wrap text-sm">{r.reason}</p>, searchValue: (r) => r.reason },
    { key: "phase", header: L("الوضع الآن", "Stage now"), cell: (r) => <div className="space-y-1"><Tag tone={r.phaseNow === "running" ? "green" : r.phaseNow === "after_close" ? "amber" : "neutral"}>{phaseLabel(r.phaseNow)}</Tag>{r.afterClose && <p className="text-xs text-amber-700">{L("طُلب بعد الإغلاق (استثنائي)", "Requested after the close (exception)")}</p>}<p className="text-xs text-muted-foreground">{L("صلاحية العرض: ", "Offer valid until: ")}{r.offerValidUntil ? fmtDateTime(r.offerValidUntil, locale) : "—"}</p></div>, searchValue: (r) => phaseLabel(r.phaseNow) },
    { key: "at", header: L("تاريخ الطلب", "Requested"), cell: (r) => fmtDateTime(r.createdAt, locale), sortValue: (r) => new Date(r.createdAt).getTime(), csv: (r) => new Date(r.createdAt).toISOString() },
    { key: "status", header: t("a.status"), cell: (r) => <div className="space-y-1"><Tag tone={r.status === "approved" ? "green" : r.status === "rejected" ? "red" : "amber"}>{statusLabel(r.status)}</Tag>{r.decisionNote && <p className="max-w-[16rem] text-xs text-muted-foreground">{r.decisionNote}</p>}</div>, searchValue: (r) => statusLabel(r.status) },
    { key: "actions", header: t("a.actions"), cell: (r) => r.status !== "requested" ? null : <div className="flex flex-wrap gap-1"><Button size="sm" data-testid="approve-withdrawal" disabled={m.isPending || !["running", "after_close"].includes(r.phaseNow)} title={!["running", "after_close"].includes(r.phaseNow) ? L("لا يمكن اعتماد السحب في هذه المرحلة.", "Withdrawal cannot be approved at this stage.") : undefined} onClick={() => { setDeciding({ row: r, approve: true }); setNote(""); }}>{L("اعتماد", "Approve")}</Button><Button size="sm" variant="outline" disabled={m.isPending} onClick={() => { setDeciding({ row: r, approve: false }); setNote(""); }}>{L("رفض", "Reject")}</Button></div> },
  ];
  const d = deciding;
  const exceptional = d?.approve && d.row.phaseNow === "after_close";
  const min = d ? (d.approve ? (exceptional ? 20 : 0) : 5) : 0;
  return <Section title={L("طلبات سحب المزايدات", "Bid withdrawal requests")} description={L("يقرر فيها موظف مخوّل. الاعتماد يُخرج المزايدة من الترتيب دون استعادة المزايدات السابقة، ويعيد احتساب الترتيب، ويبلّغ المشتري والمزوّد. لا يُحذف أي سجل.", "Decided by an authorised staff member. Approval takes the bid out of the ranking without restoring earlier bids, recomputes the ranking and tells the buyer and the provider. Nothing is deleted.")}>
    <div className="space-y-3">
      <SimpleSelect value={status} onChange={(v) => setStatus(v as typeof status)} options={STATUSES.map((v) => ({ value: v, label: v === "all" ? L("الكل", "All") : statusLabel(v) }))} ariaLabel={t("a.status")} className="sm:w-64" />
      <DataTable data={q.data} columns={columns} rowKey={(r) => r.id} isLoading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} exportName="auction-withdrawals" empty={L("لا توجد طلبات سحب بهذه الحالة.", "No withdrawal requests with this status.")} />
    </div>
    {d && <ReasonDialog open onOpenChange={(o) => { if (!o && !m.isPending) setDeciding(null); }} title={d.approve ? (exceptional ? L("اعتماد سحب استثنائي بعد الإغلاق", "Approve an exceptional withdrawal after the close") : L("اعتماد سحب المزايدة", "Approve the bid withdrawal")) : L("رفض طلب السحب", "Reject the withdrawal request")} description={<>{d.row.auctionNo ?? d.row.requestNo} · {L(`مقدم خدمة ${d.row.alias ?? "?"}`, `Provider ${d.row.alias ?? "?"}`)}</>} reason={note} setReason={setNote} required={min > 0} min={Math.max(min, 3)} max={500} pending={m.isPending} destructive={d.approve} confirmLabel={d.approve ? L("اعتماد", "Approve") : L("رفض", "Reject")} onConfirm={() => m.mutate({ id: d.row.id, approve: d.approve, note: note.trim() || undefined })}>
      {d.approve && <Note tone={exceptional ? "warn" : "info"}>{exceptional ? L("المزاد مغلق ولم تتم الترسية. الاعتماد استثنائي: اكتب المبرر بعد مراعاة مدة صلاحية العرض وحقوق الأطراف المتضررة (20 حرفاً على الأقل).", "The auction is closed and not awarded. Approval is an exception: write the justification, having weighed the offer validity and the rights of affected parties (at least 20 characters).") : L("ستخرج المزايدة من الترتيب ولن تُستعاد مزايدات المزوّد السابقة، ويمكنه المزايدة من جديد ما دام المزاد مفتوحاً. الملاحظة اختيارية وتصل إلى المزوّد.", "The bid leaves the ranking and the provider's earlier bids are not restored; they may bid again while the auction is open. The note is optional and reaches the provider.")}</Note>}
    </ReasonDialog>}
  </Section>;
}
