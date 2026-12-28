/**
 * Where each project stands: the stage bar on a project, and the follow-up board for companies and providers.
 * The stage is worked out on the server from what happened (server/services/projectStage.ts); nothing here sets it.
 */
import { PartyImage } from "@/components/app/ProfilePhoto";
import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { UserRound } from "lucide-react";
import { errMsg } from "@/lib/format";
import { Link } from "wouter";
import { AlertTriangle, Award, CheckCircle2, FileSignature, Hammer, PackageCheck, ShieldCheck, Truck, Scale } from "lucide-react";
import { trpc } from "@/lib/trpc";
import { useI18n } from "@/i18n";
import { Stepper, Tag, Money, EmptyState, ErrorState, SkeletonRows, SimpleSelect } from "@/components/app/ui";
import { useAccountKey } from "@/components/app/HeaderMenus";
import type { Outputs } from "./common";

export type StageInfo = NonNullable<Outputs["project"]["get"]["stage"]>;
type Stage = StageInfo["stage"];

const ICON: Record<Stage, typeof Award> = { award: Award, contract: FileSignature, sourcing: Truck, execution: Hammer, delivery: PackageCheck, warranty: ShieldCheck, done: CheckCircle2, cancelled: AlertTriangle };

export function useStageLabels() {
  const { L } = useI18n();
  return (stage: Stage) => ({
    award: L("الترسية", "Award"),
    contract: L("توقيع العقد", "Contract"),
    sourcing: L("التجهيز والتوريد", "Materials"),
    execution: L("التنفيذ", "Work"),
    delivery: L("التسليم والقبول", "Handover"),
    warranty: L("الضمان", "Warranty"),
    done: L("مكتمل", "Done"),
    cancelled: L("ملغى", "Cancelled"),
  })[stage];
}

/** The small flags shown next to a stage: late milestones, a dispute, waiting to start, materials on their way. */
export function StageFlags({ info, side }: { info: StageInfo; side: "buyer" | "provider" }) {
  const { L } = useI18n();
  return <>
    {info.disputed && <Tag tone="red"><Scale className="size-3" aria-hidden />{L("نزاع مفتوح", "Open dispute")}</Tag>}
    {info.overdue > 0 && <Tag tone="red" title={L("مراحل تجاوزت تاريخ استحقاقها ولم يُبلَّغ عن اكتمالها", "Milestones past their due date and not reported done")}><AlertTriangle className="size-3" aria-hidden />{L("متأخر", "Late")} · <span dir="ltr">{info.overdue}</span></Tag>}
    {info.waitingStart && <Tag tone="amber">{side === "provider" ? L("ابدأ العمل", "Start the work") : L("بانتظار بدء العمل", "Waiting to start")}</Tag>}
    {side === "provider" && info.materials && info.stage !== "sourcing" && info.materials !== "received" && <Tag tone="blue"><Truck className="size-3" aria-hidden />{info.materials === "ordered" ? L("مواد في الطريق", "Materials on the way") : L("مواد قيد الطلب", "Materials being requested")}</Tag>}
  </>;
}

/** The stage bar at the top of a project. */
export function ProjectStageBar({ info, side, actions }: { info: StageInfo; side: "buyer" | "provider"; actions?: ReactNode }) {
  const { L } = useI18n();
  const label = useStageLabels();
  const steps = info.steps;
  const current = info.stage === "done" ? steps.length : Math.max(0, steps.indexOf(info.stage));
  const hint: Partial<Record<Stage, string>> = {
    contract: L("الخطوة التالية: توقيع العقد من الطرفين.", "Next: both parties sign the contract."),
    sourcing: info.materials === "ordered" ? L("طلبت المواد من الموردين وهي في الطريق.", "Materials are ordered and on their way.") : L("تطلب المواد من الموردين على المنصة.", "You are requesting materials from suppliers on the platform."),
    execution: info.waitingStart ? (side === "provider" ? L("العقد فعّال. ابدأ العمل من زر «بدء العمل».", "The contract is active. Start from «Start work».") : L("العقد فعّال وبانتظار بدء المزود للعمل.", "The contract is active; waiting for the provider to start.")) : L("العمل جارٍ. تُتابع المراحل من تبويب «المراحل».", "Work is under way. Follow the milestones tab."),
    delivery: side === "buyer" ? L("سلّم المزود العمل. راجع التسليم وقرّر.", "The provider delivered. Review and decide.") : L("بانتظار قرار العميل على التسليم.", "Waiting for the client to decide on the delivery."),
    warranty: L("اكتمل العمل والمشروع ضمن فترة الضمان.", "The work is done and under warranty."),
    done: L("اكتمل المشروع.", "The project is complete."),
  };
  if (info.stage === "cancelled") return <section className="surface flex flex-wrap items-center gap-2 p-4" data-testid="project-stage" data-stage="cancelled"><Tag tone="amber">{label("cancelled")}</Tag><span className="text-sm text-muted-foreground">{L("أُلغي المشروع.", "The project was cancelled.")}</span></section>;
  // full-width stepper: every step with its icon and name on a computer; on a phone the numbers, with the current
  // step's name beside its circle
  return <section className="surface px-3 py-3 sm:px-5 sm:py-4" aria-label={L("مرحلة المشروع", "Project stage")} data-testid="project-stage" data-stage={info.stage}>
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-4">
      <ol className="flex w-full items-center sm:w-auto sm:flex-1" aria-label="progress">
        {steps.map((st, i) => {
          const Icon = ICON[st];
          const done = i < current;
          const active = i === current;
          return <li key={st} className={`flex items-center ${i < steps.length - 1 ? "flex-auto" : ""}`} aria-current={active ? "step" : undefined} title={label(st)}>
            <span className={`grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ring-1 sm:size-8 ${done ? "bg-teal text-white ring-teal" : active ? "bg-navy text-white ring-navy dark:bg-white dark:text-navy" : "bg-card text-muted-foreground ring-border"}`}>
              {done ? <CheckCircle2 className="size-4" aria-hidden /> : <span className="num">{i + 1}</span>}
            </span>
            <span className={`ms-1.5 shrink-0 items-center gap-1 whitespace-nowrap text-sm ${active ? "inline-flex font-bold text-foreground" : "sr-only text-muted-foreground xl:not-sr-only xl:inline-flex"}`}>
              <Icon className="hidden size-4 shrink-0 sm:block" aria-hidden />{label(st)}
            </span>
            {i < steps.length - 1 && <span className="mx-1.5 h-px min-w-3 flex-1 bg-border sm:mx-3" aria-hidden />}
          </li>;
        })}
      </ol>
      <div className="flex flex-wrap items-center gap-2 empty:hidden"><StageFlags info={info} side={side} />{actions}</div>
    </div>
    {hint[info.stage] && <p className="sr-only" data-testid="project-stage-hint">{hint[info.stage]}</p>}
  </section>;
}

type BoardItem = Outputs["project"]["board"]["items"][number];
const COLUMNS: Stage[] = ["contract", "sourcing", "execution", "delivery", "warranty", "done"];

/** Follow-up board: running projects grouped by stage. Columns on wide screens, grouped list on phones. */
export function ProjectsBoard({ side, base }: { side: "buyer" | "provider"; base: string }) {
  const { L, locale } = useI18n();
  const label = useStageLabels();
  const account = useAccountKey();
  const q = trpc.project.board.useQuery({ side, account }, { enabled: Boolean(account), retry: 1 });
  const [branch, setBranch] = useState("all");
  const [mine, setMine] = useState(false);
  const items = useMemo(() => (q.data?.items ?? []).filter((x) => (branch === "all" || x.branch === branch) && (!mine || x.owner?.isMe)), [q.data, branch, mine]);
  const branches = useMemo(() => [...new Set((q.data?.items ?? []).map((x) => x.branch).filter(Boolean))] as string[], [q.data]);
  // the client never sees the provider's materials sourcing, so that column is the provider's only
  const cols = COLUMNS.filter((c) => c !== "sourcing" || side === "provider");
  if (q.isLoading) return <SkeletonRows rows={5} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data?.items.length) return <EmptyState title={L("لا مشاريع للمتابعة بعد", "No projects to follow yet")} hint={L("يظهر المشروع هنا تلقائياً بعد الترسية، وينتقل بين المراحل وحده مع تقدم العمل.", "A project appears here once a request is awarded and moves between stages by itself as work goes on.")} />;
  const late = items.filter((x) => x.stage.overdue > 0).length;
  return <div className="space-y-3" data-testid="projects-board">
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {cols.map((c) => <a key={c} href={`#stage-${c}`} className="rounded-full border border-border px-3 py-1 text-xs hover:bg-muted lg:hidden">{label(c)} · <span dir="ltr">{items.filter((x) => x.stage.stage === c).length}</span></a>)}
      {q.data.items.some((x) => x.owner) && <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" className="size-4 accent-[var(--teal)]" checked={mine} onChange={(e) => setMine(e.target.checked)} data-testid="board-mine" />{L("مشاريعي فقط", "Only mine")}</label>}
      {late > 0 && <Tag tone="red"><AlertTriangle className="size-3" aria-hidden />{L("مشاريع متأخرة", "Late projects")}: <span dir="ltr">{late}</span></Tag>}
      {branches.length > 0 && <div className="ms-auto w-56"><SimpleSelect value={branch} onChange={setBranch} ariaLabel={L("الفرع", "Branch")} options={[{ value: "all", label: L("كل الفروع", "All branches") }, ...branches.map((b) => ({ value: b, label: b }))]} /></div>}
    </div>
    <div className="grid gap-3 lg:grid-flow-col lg:auto-cols-[minmax(12.5rem,1fr)] lg:overflow-x-auto lg:pb-2">
      {cols.map((c) => {
        const Icon = ICON[c];
        const list = items.filter((x) => x.stage.stage === c);
        return <section key={c} id={`stage-${c}`} className={`rounded-xl bg-muted/40 p-2.5 ${list.length ? "" : "hidden lg:block"}`} data-testid="board-col" data-stage={c} aria-label={label(c)}>
          <h3 className="mb-2 flex items-center gap-1.5 px-1 text-sm font-semibold"><Icon className="size-4 text-teal" aria-hidden />{label(c)}<span className="ms-auto rounded-full bg-card px-2 text-xs text-muted-foreground" dir="ltr">{list.length}</span></h3>
          <div className="space-y-2">
            {list.length ? list.map((x) => <BoardCard key={x.id} x={x} base={base} side={side} locale={locale} />) : <p className="px-1 py-3 text-xs text-muted-foreground">{L("لا شيء هنا", "Nothing here")}</p>}
          </div>
        </section>;
      })}
    </div>
  </div>;
}

function BoardCard({ x, base, side, locale }: { x: BoardItem; base: string; side: "buyer" | "provider"; locale: string }) {
  const { L } = useI18n();
  const who = typeof x.counterparty === "string" ? x.counterparty : x.counterparty ? (locale === "ar" ? x.counterparty.ar : x.counterparty.en) : null;
  return <Link href={`${base}/projects/${x.id}`} className="block rounded-lg border border-border bg-card p-3 text-sm shadow-xs transition hover:border-teal focus-visible:outline-2 focus-visible:outline-teal" data-testid="board-card" data-stage={x.stage.stage}>
    <p className="text-xs font-semibold text-teal" dir="ltr">{x.projectNo}</p>
    <p className="mt-0.5 line-clamp-2 font-medium">{x.title}</p>
    {x.owner && <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-muted-foreground" data-testid="board-owner"><UserRound className="size-3" aria-hidden />{x.owner.isMe ? L("أنت المسؤول", "You are in charge") : x.owner.name}</p>}
    {who && <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground"><PartyImage src={x.counterpartyImage} name={who} className="size-5 text-[10px]" />{side === "buyer" ? L("المزود: ", "Provider: ") : L("العميل: ", "Client: ")}{who}</p>}
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {x.total && <span className="text-xs"><Money value={x.total} currency={x.currency ?? "AED"} /></span>}
      {x.branch && <Tag>{x.branch}</Tag>}
      <StageFlags info={x.stage} side={side} />
    </div>
  </Link>;
}

type OwnerInfo = Outputs["project"]["get"]["ownerInfo"];

/** Who is in charge of the project on the caller's side (companies only); owners and managers can change it. */
export function ProjectOwnerControl({ projectId, info }: { projectId: string; info: OwnerInfo }) {
  const { t, L } = useI18n();
  const utils = trpc.useUtils();
  const [editing, setEditing] = useState(false);
  const opts = trpc.projectOwner.options.useQuery({ projectId }, { enabled: editing && info.canAssign });
  const set = trpc.projectOwner.set.useMutation({
    onSuccess: () => { toast.success(L("تم تحديث المسؤول عن المشروع", "Person in charge updated")); setEditing(false); void utils.project.invalidate(); },
    onError: (e) => toast.error(errMsg(e, t)),
  });
  if (!info.company) return null;
  return <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="project-owner">
    <UserRound className="size-4 text-teal" aria-hidden />
    <span className="text-muted-foreground">{L("المسؤول عن المشروع:", "In charge:")}</span>
    <span className="font-medium" data-testid="project-owner-name">{info.owner ? (info.owner.isMe ? L("أنت", "You") : info.owner.name) : L("لم يُحدَّد بعد", "Not set yet")}</span>
    {info.canAssign && !editing && <button type="button" className="text-xs font-medium text-teal underline-offset-4 hover:underline" onClick={() => setEditing(true)} data-testid="project-owner-edit">{info.owner ? L("تغيير", "Change") : L("تعيين", "Assign")}</button>}
    {editing && <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
      <div className="w-60"><SimpleSelect value={info.owner ? String(info.owner.userId) : "none"} onChange={(v) => set.mutate({ projectId, userId: v === "none" ? null : Number(v) })} disabled={set.isPending || opts.isLoading} ariaLabel={L("المسؤول عن المشروع", "Person in charge")}
        options={[{ value: "none", label: L("بدون مسؤول", "Nobody") }, ...(opts.data?.items ?? []).map((m) => ({ value: String(m.userId), label: m.name ?? `#${m.userId}` }))]} /></div>
      <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => setEditing(false)}>{t("a.cancel")}</button>
    </div>}
  </div>;
}
