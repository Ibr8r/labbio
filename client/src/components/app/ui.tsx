import { useEmbedded } from "@/components/app/embedded";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
  FileText,
} from "lucide-react";
import { Link } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { fmtDuration, fmtMoney, errMsg } from "@/lib/format";
import {
  uploadFiles,
  type UploadContext,
  type UploadedFile,
} from "@/lib/upload";

/* ---------------------------------------------------------------- brand */

/** LabiBid app icon (navy tile, white ب, mint dot). */
export function LogoMark({ className }: { className?: string }) {
  return <img src="/labibid-icon.png" alt="" aria-hidden="true" width={32} height={32} className={cn("size-8 shrink-0 rounded-[9px]", className)} />;
}

/**
 * LabiBid lockup (symbol + لبيبد + LabiBid). The navy/teal file sits on light backgrounds and the
 * white/mint file on dark ones (`inverted`, or the site's dark mode).
 */
export function Wordmark({
  className,
  inverted = false,
}: {
  className?: string;
  inverted?: boolean;
}) {
  const img = "h-10 w-auto shrink-0";
  return (
    <span className={cn("inline-flex items-center select-none", className)} data-testid="brand-logo">
      {inverted ? (
        <img src="/labibid-logo-dark.png" alt="LabiBid لبيبد" width={97} height={40} className={img} />
      ) : (
        <>
          <img src="/labibid-logo.png" alt="LabiBid لبيبد" width={97} height={40} className={cn(img, "dark:hidden")} />
          <img src="/labibid-logo-dark.png" alt="LabiBid لبيبد" width={97} height={40} className={cn(img, "hidden dark:block")} />
        </>
      )}
    </span>
  );
}

export const Logo = Wordmark;

/* --------------------------------------------------------------- states */

export function PageHeader({
  title,
  subtitle,
  actions,
  back,
  badge,
  className,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: ReactNode;
  badge?: ReactNode;
  className?: string;
}) {
  const embedded = useEmbedded();
  const H = embedded ? "h2" : "h1";
  return (
    <div className={cn(embedded ? "mb-4" : "mb-6", className)}>
      {back && !embedded && <div className="mb-3 min-w-0">{back}</div>}
      <div className="flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
      <div className="min-w-0 sm:flex-[1_1_20rem]">
        <div className="flex flex-wrap items-center gap-3">
          <H className={embedded ? "text-lg font-bold text-foreground" : "text-2xl font-bold tracking-tight text-foreground sm:text-[1.7rem]"}>
            {typeof title === "string" ? <span dir="auto">{title}</span> : title}
          </H>
          {badge}
        </div>
        {subtitle && (
          <div className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
            {subtitle}
          </div>
        )}
      </div>
      {actions && (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
      </div>
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  hint,
  action,
  className,
}: {
  icon?: ReactNode;
  title: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/50 px-6 py-12 text-center",
        className
      )}
    >
      <div className="mb-3 grid size-12 place-items-center rounded-full bg-accent text-accent-foreground">
        {icon ?? <FileText className="size-6" aria-hidden />}
      </div>
      <p className="text-base font-semibold text-foreground">{title}</p>
      {hint && (
        <div className="mt-1 max-w-md text-sm text-muted-foreground">
          {hint}
        </div>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({
  error,
  onRetry,
  title,
  className,
}: {
  error?: unknown;
  onRetry?: () => void;
  title?: string;
  className?: string;
}) {
  const { t, L } = useI18n();
  // AUD-3: a record that is not there (or not yours) cannot be fixed by retrying: say so and offer a way back
  const code = (error as { data?: { code?: string } } | null | undefined)?.data?.code;
  const gone = code === "NOT_FOUND" || code === "FORBIDDEN";
  return (
    <div
      role="alert"
      data-testid={gone ? "not-found-state" : undefined}
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-destructive/30 bg-destructive/5 px-6 py-10 text-center",
        className
      )}
    >
      <AlertCircle className="mb-2 size-7 text-destructive" aria-hidden />
      <p className="font-semibold text-foreground">
        {title ?? (gone ? L("غير موجود أو لا تملك صلاحية الوصول إليه", "Not found, or you do not have access to it") : t("e.loadFailed"))}
      </p>
      {error != null && (
        <p className="mt-1 max-w-md text-sm text-muted-foreground">
          {errMsg(error, t)}
        </p>
      )}
      {gone ? (
        <Button variant="outline" size="sm" className="mt-4" onClick={() => (window.history.length > 1 ? window.history.back() : window.location.assign("/"))}>
          {L("رجوع", "Go back")}
        </Button>
      ) : (
        onRetry && (
          <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>
            <RefreshCw className="size-4" aria-hidden /> {t("a.retry")}
          </Button>
        )
      )}
    </div>
  );
}

export function SkeletonRows({
  rows = 5,
  className,
}: {
  rows?: number;
  className?: string;
}) {
  return (
    <div
      className={cn("space-y-3", className)}
      aria-busy="true"
      aria-label="loading"
    >
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4">
          <Skeleton className="h-5 w-5 rounded-full" />
          <Skeleton className="h-5 flex-1" />
          <Skeleton className="hidden h-5 w-28 sm:block" />
          <Skeleton className="hidden h-5 w-20 md:block" />
        </div>
      ))}
    </div>
  );
}

export function PageSkeleton() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-72 rounded-xl" />
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <Loader2 className={cn("size-4 animate-spin", className)} aria-hidden />
  );
}

/* ---------------------------------------------------------------- data */

export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "default",
  className,
  href,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  icon?: ReactNode;
  tone?: "default" | "teal" | "gold" | "danger";
  className?: string;
  /** The list the figure counts: the whole card opens it. */
  href?: string;
}) {
  const tones = {
    default: "bg-navy/5 text-navy dark:bg-white/10 dark:text-white",
    teal: "bg-teal/10 text-teal-600",
    gold: "bg-gold/15 text-[#8a6d12] dark:text-gold",
    danger: "bg-destructive/10 text-destructive",
  } as const;
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        {icon && (
          <div
            className={cn(
              "grid size-9 shrink-0 place-items-center rounded-lg",
              tones[tone]
            )}
          >
            {icon}
          </div>
        )}
      </div>
      <p
        className="num mt-2 text-2xl font-bold tracking-tight text-foreground"
        dir="ltr"
      >
        {value}
      </p>
      {hint && <div className="mt-1 text-xs text-muted-foreground">{hint}</div>}
    </>
  );
  return href ? (
    <Link href={href} className={cn("surface block p-4 shadow-xs transition-colors hover:border-teal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-5", className)} data-testid="stat-link">{body}</Link>
  ) : (
    <div className={cn("surface p-4 shadow-xs sm:p-5", className)}>{body}</div>
  );
}

export function Money({
  value,
  currency = "AED",
  className,
}: {
  value: string | number | null | undefined;
  currency?: string | null;
  className?: string;
}) {
  return (
    <span
      className={cn("num whitespace-nowrap tabular-nums", className)}
      dir="ltr"
    >
      {fmtMoney(value, currency ?? "AED")}
    </span>
  );
}

export function Num({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("num tabular-nums", className)} dir="ltr">
      {children}
    </span>
  );
}

/* -------------------------------------------------------------- badges */

const GREEN = new Set([
  "paid",
  "confirmed",
  "processed",
  "completed",
  "verified",
  "accepted",
  "active",
  "awarded",
  "resolved_buyer",
  "resolved_provider",
  "resolved_split",
  "approved",
  "published_ok",
]);
const AMBER = new Set([
  "pending",
  "pending_approval",
  "pending_confirmation",
  "awaiting_confirmation",
  "awaiting_acceptance",
  "awaiting_response",
  "issued",
  "submitted",
  "open",
  "under_review",
  "reported",
  "scheduled",
  "needs_information",
  "partially_paid",
  "in_progress_ticket",
]);
const BLUE = new Set([
  "published",
  "in_progress",
  "revised",
  "shortlisted",
  "running",
  "signed_buyer",
  "signed_provider",
  "scheduled_a",
  "sent",
  "invited",
]);
const RED = new Set([
  "disputed",
  "escalated",
  "overdue",
  "failed",
  "suspended",
  "rejected",
  "cancelled",
  "expired",
  "no_award",
  "withdrawn",
  "refunded",
]);

export function statusTone(
  status: string | null | undefined
): "green" | "amber" | "blue" | "red" | "neutral" {
  if (!status) return "neutral";
  if (GREEN.has(status)) return "green";
  if (RED.has(status)) return "red";
  if (AMBER.has(status)) return "amber";
  if (BLUE.has(status)) return "blue";
  return "neutral";
}

/** Calm status colours (index.css --st-*): a light chip with a coloured dot; "urgent" is the one strong, filled tone. */
const toneCls = {
  green: "bg-[var(--st-done-bg)] text-[var(--st-done-fg)] [--dot:var(--st-done-dot)]",
  amber: "bg-[var(--st-warn-bg)] text-[var(--st-warn-fg)] [--dot:var(--st-warn-dot)]",
  blue: "bg-[var(--st-info-bg)] text-[var(--st-info-fg)] [--dot:var(--st-info-dot)]",
  red: "bg-[var(--st-bad-bg)] text-[var(--st-bad-fg)] [--dot:var(--st-bad-dot)]",
  neutral: "bg-[var(--st-neutral-bg)] text-[var(--st-neutral-fg)] [--dot:var(--st-neutral-dot)]",
  urgent: "bg-[var(--st-urgent-bg)] text-[var(--st-urgent-fg)] [--dot:currentColor]",
} as const;

/** Statuses that must catch the eye at once (late / overdue): shown filled, not calm. */
const URGENT_STATUS = new Set(["overdue", "late"]);
const Dot = () => <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--dot)]" />;

export type StatusKind =
  | "plan"
  | "milestone"
  | "change"
  | "return"
  | "claim"
  | "request"
  | "quote"
  | "project"
  | "contract"
  | "invoice"
  | "payment"
  | "refund"
  | "verif"
  | "dispute"
  | "ticket"
  | "auction";

/**
 * W9: the one source for a status's name, the `st.<kind>.<status>` dictionary. Every screen asks here, so a status
 * reads the same in the badge, the hub cards, the lists and the timeline. Unknown values show as they are.
 */
export function useStatusText() {
  const { t } = useI18n();
  return useCallback((kind: StatusKind, status: string | null | undefined) => {
    if (!status) return "—";
    const key = `st.${kind}.${status}`;
    const v = t(key);
    return v === key ? status : v;
  }, [t]);
}

export function StatusBadge({
  kind,
  status,
  className,
}: {
  kind: StatusKind;
  status: string | null | undefined;
  className?: string;
}) {
  const { t } = useI18n();
  const key = `st.${kind}.${status ?? ""}`;
  const label = t(key);
  const tone = status && URGENT_STATUS.has(status) ? "urgent" : statusTone(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap",
        toneCls[tone],
        className
      )}
    >
      <Dot />
      {label === key ? (status ?? "—") : label}
    </span>
  );
}

export function Tag({
  children,
  tone = "neutral",
  className,
  title,
}: {
  children: ReactNode;
  tone?: "green" | "amber" | "blue" | "red" | "neutral" | "teal" | "gold" | "urgent";
  className?: string;
  title?: string;
}) {
  const teal = "bg-[var(--st-run-bg)] text-[var(--st-run-fg)]";
  const gold = "bg-[var(--st-warn-bg)] text-[var(--st-warn-fg)]";
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        tone === "teal" ? teal : tone === "gold" ? gold : toneCls[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

/* ---------------------------------------------------------------- notes */

export function Note({
  children,
  tone = "info",
  icon,
  className,
  title,
  "data-testid": testId,
}: {
  children: ReactNode;
  tone?: "info" | "privacy" | "warn" | "success" | "legal";
  icon?: ReactNode;
  className?: string;
  title?: ReactNode;
  "data-testid"?: string;
}) {
  const cls = {
    info: "border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-400/30 dark:bg-sky-400/10 dark:text-sky-100",
    privacy:
      "border-teal/30 bg-teal/5 text-teal-950 dark:bg-teal/10 dark:text-teal-100",
    warn: "border-amber-200 bg-amber-50 text-amber-950 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-100",
    success:
      "border-emerald-200 bg-emerald-50 text-emerald-950 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-100",
    legal:
      "border-slate-200 bg-slate-50 text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300",
  }[tone];
  const Icon =
    tone === "privacy"
      ? ShieldCheck
      : tone === "warn"
        ? AlertCircle
        : tone === "success"
          ? CheckCircle2
          : tone === "legal"
            ? Lock
            : Info;
  return (
    <div
      role="note"
      data-testid={testId}
      className={cn(
        "flex gap-3 rounded-lg border px-4 py-3 text-sm",
        cls,
        className
      )}
    >
      <span className="mt-0.5 shrink-0">
        {icon ?? <Icon className="size-4" aria-hidden />}
      </span>
      <div className="min-w-0">
        {title && <p className="font-semibold">{title}</p>}
        <div className={cn(title && "mt-0.5", "leading-relaxed")}>
          {children}
        </div>
      </div>
    </div>
  );
}

export const PrivacyNote = ({
  children,
  className,
  title,
}: {
  children: ReactNode;
  className?: string;
  title?: ReactNode;
}) => (
  <Note tone="privacy" className={className} title={title}>
    {children}
  </Note>
);

/* --------------------------------------------------------------- layout */

export function Section({
  title,
  description,
  actions,
  children,
  className,
  id,
}: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={cn("surface min-w-0 p-4 sm:p-6", className)}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title && (
              <h2 className="text-base font-semibold text-foreground">
                {title}
              </h2>
            )}
            {description && (
              <p className="mt-1 text-sm text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {actions && (
            <div className="flex flex-wrap items-center gap-2">{actions}</div>
          )}
        </div>
      )}
      {children}
    </section>
  );
}

export function Field({
  label,
  required,
  error,
  hint,
  children,
  htmlFor,
  className,
}: {
  label: ReactNode;
  required?: boolean;
  error?: string | null;
  hint?: ReactNode;
  children: ReactNode;
  htmlFor?: string;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <label
        htmlFor={htmlFor}
        className="block text-sm font-medium text-foreground"
      >
        {label}
        {required && (
          <span className="ms-1 text-destructive" aria-hidden>
            *
          </span>
        )}
      </label>
      {children}
      {hint && !error && (
        <div className="text-xs text-muted-foreground">{hint}</div>
      )}
      {error && (
        <p className="text-xs font-medium text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function KV({
  items,
  className,
}: {
  items: Array<{ k: ReactNode; v: ReactNode; className?: string }>;
  className?: string;
}) {
  return (
    <dl
      className={cn(
        "grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[minmax(0,11rem)_1fr]",
        className
      )}
    >
      {items.map((it, i) => (
        <div key={i} className={cn("contents", it.className)}>
          <dt className="text-muted-foreground">{it.k}</dt>
          <dd className="min-w-0 font-medium text-foreground break-words">
            {it.v ?? "—"}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Stepper({
  steps,
  current,
  className,
}: {
  steps: Array<{ key: string; label: ReactNode }>;
  current: number;
  className?: string;
}) {
  return (
    <ol
      className={cn("flex flex-wrap items-center gap-y-2", className)}
      aria-label="progress"
    >
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={s.key}
            className="flex items-center gap-2"
            aria-current={active ? "step" : undefined}
          >
            <span
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-full text-xs font-bold ring-1",
                done
                  ? "bg-teal text-white ring-teal"
                  : active
                    ? "bg-navy text-white ring-navy dark:bg-white dark:text-navy"
                    : "bg-card text-muted-foreground ring-border"
              )}
            >
              {done ? <CheckCircle2 className="size-4" aria-hidden /> : i + 1}
            </span>
            <span
              className={cn(
                "text-sm",
                active
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground"
              )}
            >
              {s.label}
            </span>
            {i < steps.length - 1 && (
              <span
                className="mx-2 hidden h-px w-8 bg-border sm:block"
                aria-hidden
              />
            )}
          </li>
        );
      })}
    </ol>
  );
}

/* ------------------------------------------------------------- controls */

export type Opt = { value: string; label: string };

const EMPTY_OPT = "__empty__";
export function SimpleSelect({
  value,
  onChange,
  options,
  placeholder,
  className,
  disabled,
  id,
  ariaLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  options: Opt[];
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
}) {
  // Radix Select forbids an item value of "" (it means "no value"), so an empty-string option ("All", "Any") is rendered with a sentinel and mapped back.
  const empty = options.find(o => o.value === "");
  return (
    <Select
      // Keep Radix controlled for the component lifetime. An empty value is
      // represented by a stable sentinel instead of switching to undefined.
      // (with no empty option, "" shows the placeholder: nothing chosen yet)
      value={value === "" && empty ? EMPTY_OPT : value}
      onValueChange={v => {
        if (!empty && (!v || v === EMPTY_OPT)) return;
        onChange(v === EMPTY_OPT ? "" : v);
      }}
      disabled={disabled}
    >
      <SelectTrigger
        id={id}
        aria-label={ariaLabel}
        className={cn("h-9 w-full min-w-0 bg-card", className)}
      >
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {empty && <SelectItem value={EMPTY_OPT}>{empty.label}</SelectItem>}
        {options
          .filter(o => o.value !== "")
          .map(o => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
      </SelectContent>
    </Select>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  pending,
  destructive,
  children,
  confirmDisabled,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void | Promise<void>;
  pending?: boolean;
  destructive?: boolean;
  children?: ReactNode;
  confirmDisabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className={!description ? "sr-only" : undefined}>
            {description ?? t("a.confirm")}
          </DialogDescription>
        </DialogHeader>
        {children && <div className="space-y-3">{children}</div>}
        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            {cancelLabel ?? t("a.cancel")}
          </Button>
          <Button
            variant={destructive ? "destructive" : "default"}
            onClick={() => void onConfirm()}
            disabled={pending || confirmDisabled}
          >
            {pending && <Spinner />} {confirmLabel ?? t("a.confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------- uploads */

export function FileUploader({
  context,
  requestId,
  quotationId,
  messageId,
  conversationId,
  disputeId,
  docType,
  note,
  orgId,
  projectId,
  value,
  onChange,
  accept,
  multiple = true,
  label,
  hint,
  disabled,
  maxFiles,
  maxFileSize,
}: {
  context: UploadContext;
  requestId?: string;
  quotationId?: string;
  messageId?: string;
  conversationId?: string;
  disputeId?: string;
  docType?: string;
  note?: string;
  orgId?: string;
  projectId?: string;
  value: UploadedFile[];
  onChange: (files: UploadedFile[]) => void;
  accept?: string;
  multiple?: boolean;
  label?: string;
  hint?: string;
  disabled?: boolean;
  maxFiles?: number;
  maxFileSize?: number;
}) {
  const { t, L } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);

  async function handle(list: FileList | File[] | null) {
    if (!list || !list.length) return;
    const selected = Array.from(list);
    if (maxFiles != null && value.length + selected.length > maxFiles) {
      toast.error(L(`الحد الأقصى ${maxFiles} ملفات`, `Maximum ${maxFiles} files`));
      return;
    }
    if (maxFileSize != null && selected.some(f => f.size > maxFileSize)) {
      toast.error(L(`أقصى حجم للملف ${Math.round(maxFileSize / 1024 / 1024)} ميغابايت`, `Maximum file size is ${Math.round(maxFileSize / 1024 / 1024)} MB`));
      return;
    }
    setBusy(true);
    try {
      const out = await uploadFiles(selected, {
        context,
        requestId,
        quotationId,
        messageId,
        conversationId,
        disputeId,
        docType,
        note,
        orgId,
        projectId,
      });
      for (const f of out)
        if (f.warning) toast.warning(`${f.name}: ${f.warning}`);
      onChange([...(multiple ? value : []), ...out]);
    } catch (e) {
      toast.error(errMsg(e, t));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div className="space-y-2">
      <div
        role="button"
        tabIndex={disabled || busy ? -1 : 0}
        aria-disabled={disabled || busy}
        onClick={() => !disabled && !busy && input.current?.click()}
        onKeyDown={e =>
          (e.key === "Enter" || e.key === " ") &&
          !disabled &&
          !busy &&
          (e.preventDefault(), input.current?.click())
        }
        onDragOver={e => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={e => (
          e.preventDefault(),
          setOver(false),
          void handle(e.dataTransfer.files)
        )}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors",
          over
            ? "border-teal bg-teal/5"
            : "border-border bg-muted/40 hover:border-teal/60",
          (disabled || busy) && "pointer-events-none opacity-60"
        )}
      >
        <Upload className="size-5 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium">
          {busy ? (
            <Spinner className="inline size-4" />
          ) : (
            (label ?? t("a.upload"))
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {hint ??
            "PDF, JPG, PNG, WEBP, XLSX, DOCX, CSV · 10 MB max · private storage"}
        </p>
        <input
          ref={input}
          type="file"
          hidden
          accept={accept}
          multiple={multiple}
          onChange={e => void handle(e.target.files)}
        />
      </div>
      {value.length > 0 && (
        <ul className="space-y-1.5">
          {value.map(f => (
            <li
              key={f.id}
              className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-sm"
            >
              <FileText
                className="size-4 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="num text-xs text-muted-foreground">
                {Math.max(1, Math.round(f.size / 1024))} KB
              </span>
              <button
                type="button"
                className="grid size-8 place-items-center rounded hover:bg-muted"
                aria-label={`${L("إزالة", "Remove")}: ${f.name}`}
                onClick={() => onChange(value.filter(x => x.id !== f.id))}
              >
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-muted-foreground">
        {t("p.contactFilter")}
      </p>
    </div>
  );
}

/* ----------------------------------------------------------------- time */

export function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

/** Countdown to a server deadline. Client clock only for display; the server enforces deadlines. */
export function Countdown({
  to,
  className,
  onDone,
  serverOffsetMs = 0,
}: {
  to: Date | string | null | undefined;
  className?: string;
  onDone?: () => void;
  serverOffsetMs?: number;
}) {
  const now = useNow(1000);
  const target = to ? new Date(to).getTime() : NaN;
  const left = Number.isFinite(target) ? target - (now + serverOffsetMs) : NaN;
  const done = !Number.isFinite(left) || left <= 0;
  const doneRef = useRef(false);
  useEffect(() => {
    if (done && !doneRef.current) {
      doneRef.current = true;
      onDone?.();
    }
    if (!done) doneRef.current = false;
  }, [done, onDone]);
  return (
    <span
      className={cn(
        "num tabular-nums",
        done && "text-muted-foreground",
        className
      )}
      dir="ltr"
    >
      {Number.isFinite(left) ? fmtDuration(left) : "—"}
    </span>
  );
}

/**
 * After a form refuses to submit, bring the first field error into view (and focus its field), so on a phone the
 * person sees what is missing instead of only a toast at the bottom of a long form.
 */
export function revealFirstError() {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const err = document.querySelector<HTMLElement>("main [role=alert]");
    if (!err) return;
    err.scrollIntoView({ block: "center", behavior: "smooth" });
    const field = err.parentElement?.querySelector<HTMLElement>("input, textarea, button[role=combobox], button[role=checkbox]");
    field?.focus({ preventScroll: true });
  }));
}

/** A platform reference number (account 00307, LAB-REQ-2026-000034…): left-to-right, monospaced, selectable. */
export function RefNo({ no, className }: { no?: string | null; className?: string }) {
  if (!no) return <span className="text-muted-foreground">—</span>;
  return <span dir="ltr" className={cn("num select-all whitespace-nowrap font-mono text-xs", className)} data-refno={no}>{no}</span>;
}
