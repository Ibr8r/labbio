import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { Link } from "wouter";
import { useI18n } from "@/i18n";
import { Section } from "@/components/app/ui";

type Action = {
  key: string;
  title: string;
  hint: string;
  href: string;
  icon: ReactNode;
};

export function NextActions({ title, description, items }: { title: string; description?: string; items: Action[] }) {
  const { L } = useI18n();
  if (!items.length) return null;
  return (
    <Section title={title} description={description}>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {items.map(item => (
          <Link key={item.key} href={item.href} className="group rounded-xl border border-border bg-card p-4 text-start transition hover:-translate-y-0.5 hover:border-teal/60 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal">
            <div className="flex items-start gap-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-teal/10 text-teal">{item.icon}</span>
              <div className="min-w-0">
                <h3 className="font-semibold group-hover:text-teal">{item.title}</h3>
                <p className="mt-1 text-sm leading-6 text-muted-foreground">{item.hint}</p>
                <span className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-teal">{L("فتح", "Open")}<ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden /></span>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </Section>
  );
}
