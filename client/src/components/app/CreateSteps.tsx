import { Check } from "lucide-react";

/**
 * The same step header on every account-opening form (company, provider, merchant): where the person is,
 * and that the account goes to review at the end.
 */
export function CreateSteps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="mb-6 flex flex-wrap items-center gap-x-2 gap-y-2 text-sm" data-testid="create-steps" aria-label="steps">
      {steps.map((label, i) => {
        const done = i < current, active = i === current;
        return (
          <li key={label} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
            <span className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${done ? "bg-teal text-white" : active ? "bg-navy text-white dark:bg-teal" : "bg-muted text-muted-foreground"}`}>
              {done ? <Check className="size-3.5" aria-hidden /> : i + 1}
            </span>
            <span className={active ? "font-semibold text-foreground" : "text-muted-foreground"}>{label}</span>
            {i < steps.length - 1 && <span className="mx-1 h-px w-6 bg-border" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}
