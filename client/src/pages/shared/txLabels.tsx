/**
 * «معاملاتي»: the words and links shared by its table, board, calendar and the stage bar above the hub — one place, so a
 * stage, a phase, a type or a method reads the same in every view (the stages themselves come from the server's engine).
 */
import { Link, useLocation } from "wouter";
import { useI18n } from "@/i18n";
import { providerBase, workspaceOf } from "@/lib/me";
import { Button } from "@/components/ui/button";
import type { TxPhase } from "@shared/txPhases";
import type { BoardColumn } from "@shared/txBoard";
import type { RouterOutputs } from "../buyer/_shared";
import { PENDING_KIND } from "./Pending";

type Row = RouterOutputs["transaction"]["list"]["items"][number];
type PartyName = Row["parts"][number]["counterparty"];
export type NextStep = Row["next"];

export type L = (ar: string, en: string) => string;

export const STAGE: Record<string, [string, string]> = {
  draft: ["مسودة", "Draft"], approval: ["الموافقة الداخلية", "Internal approval"], competition: ["استقبال العروض", "Receiving offers"],
  evaluation: ["التقييم والترسية", "Evaluation & award"], contract: ["التعاقد", "Contracting"], preparation: ["التجهيز", "Preparation"],
  execution: ["التنفيذ", "Execution"], delivery: ["التسليم والاستلام", "Delivery & acceptance"], settlement: ["التسوية المالية", "Settlement"],
  closed: ["مقفلة", "Closed"], aftercare: ["الضمان وما بعد الإقفال", "Warranty & aftercare"],
  held: ["موقوفة (نزاع)", "Held (dispute)"], cancelled: ["ملغاة", "Cancelled"], no_award: ["انتهت دون ترسية", "Ended without award"],
  not_awarded: ["لم تُرسَ عليك", "Not awarded to you"], multi: ["متعددة المراحل", "Multiple stages"],
  // the type-specific names of a shared stage (STEP_VARIANTS)
  prepare_shipment: ["تجهيز الشحنة", "Preparing the shipment"], dispatch: ["الشحن والتوصيل", "Dispatch & delivery"],
  rental_period: ["فترة الإيجار", "Rental period"], plan_approval: ["اعتماد خطة الصيانة", "Maintenance plan approval"], visits: ["الزيارات الدورية", "Scheduled visits"],
};
export const PHASE: Record<TxPhase | "multi" | Exclude<BoardColumn, TxPhase>, [string, string]> = {
  sourcing: ["المشتريات والمنافسات", "Sourcing & competition"], contracting: ["التعاقد", "Contracting"], preparation: ["التجهيز", "Preparation"],
  execution: ["التنفيذ", "Execution"], delivery: ["التسليم والاستلام", "Delivery & acceptance"], settlement: ["التسوية والإقفال", "Settlement & closing"],
  multi: ["متعددة المراحل", "Multiple stages"],
  held: ["الموقوفة", "On hold"], ended: ["انتهت أو أُلغيت", "Ended or cancelled"],
};
export const VARIANT: Record<string, [string, string]> = { service: ["خدمة", "Service"], supply: ["توريد", "Supply"], rental: ["إيجار", "Rental"], recurring: ["خدمة دورية", "Recurring service"] };
export const METHOD: Record<string, [string, string]> = { rfq: ["طلب عروض", "Request for quotes"], sealed: ["عروض مغلقة", "Sealed offers"], auction: ["مزاد عكسي", "Reverse auction"], tender: ["مناقصة", "Tender"] };
export const CONDITION: Record<string, [string, string]> = {
  dispute: ["نزاع على جزء", "Dispute on a part"], change: ["أمر تغيير معلّق", "Change order pending"], return: ["إرجاع مفتوح", "Open return"],
  payment: ["دفعة بانتظار التأكيد", "Payment awaiting confirmation"], credit: ["رصيد دائن مستحق", "Credit owed"], unawarded: ["بنود لم تُرسَ بعد", "Lines not yet awarded"],
};
export const BUCKET_TONE = { active: "blue", held: "red", done: "green" } as const;

export const stageText = (L: L, stage: string, labels?: Partial<Record<string, string>>) => { const k = labels?.[stage] ?? stage; const x = STAGE[k] ?? STAGE[stage]; return x ? L(x[0], x[1]) : stage; };
export const pick = (L: L, m: Record<string, [string, string]>, k: string) => (m[k] ? L(m[k][0], m[k][1]) : k);

export function useBases() {
  const [path] = useLocation();
  const ws = workspaceOf(path);
  const base = ws === "company" ? "/company" : ws === "provider" ? "/provider" : ws === "supplier" ? "/supplier" : "/app";
  const sideBase = (side: "buyer" | "provider") => (side === "buyer" ? (ws === "company" ? "/company" : "/app") : providerBase());
  return { base, sideBase, isBuyerSide: ws === "buyer" || ws === "company" };
}

/** Where the row opens: the request for its buyer side, the provider's own part (or its opportunity), a member's share (or the group). */
export function openHref(r: Pick<Row, "viewer" | "requestId" | "groupCode"> & { parts: Array<{ projectId: string }> }, base: string) {
  if (r.viewer === "buyer") return `${base}/requests/${r.requestId}`;
  if (r.parts.length === 1) return `${base}/projects/${r.parts[0].projectId}`;
  if (r.viewer === "provider") return `${base}/opportunities/${r.requestId}`;
  return r.groupCode ? `/group/${r.groupCode}` : `${base}/requests/${r.requestId}`;
}

export function Party({ name }: { name: PartyName }) {
  const { locale } = useI18n();
  if (!name) return null;
  return <>{typeof name === "string" ? name : locale === "ar" ? name.ar : name.en}</>;
}

export function NextAction({ next, sideBase, compact }: { next: NextStep; sideBase: (s: "buyer" | "provider") => string; compact?: boolean }) {
  const { L } = useI18n();
  if (!next) return <span className="text-xs text-muted-foreground">—</span>;
  const k = PENDING_KIND[next.kind as keyof typeof PENDING_KIND];
  const href = next.href ?? `${sideBase(next.side)}/${next.path}`;
  return <Button size="sm" variant={next.priority === "high" ? "default" : "outline"} className={compact ? "h-7 px-2 text-xs" : "w-full"} asChild>
    <Link href={href} onClick={(e) => e.stopPropagation()}>{k ? k.action(L) : L("متابعة", "Continue")}{next.count > 1 && <span className="num rounded-full bg-white/25 px-1.5 text-[11px]">{next.count}</span>}</Link>
  </Button>;
}

