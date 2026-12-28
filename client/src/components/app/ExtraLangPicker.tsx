import { Languages } from "lucide-react";
import { useI18n } from "@/i18n";
import { EXTRA_LANGS, type ExtraLang } from "@/i18n/extraLangs";
import { cn } from "@/lib/utils";

/**
 * Interface language for providers and their workers: Arabic, English, Urdu or Hindi.
 * Each choice is written in its own language so a worker who reads only one of them can find it.
 * Urdu and Hindi translate the provider's daily pages; anything not yet translated shows in English.
 */
export function ExtraLangPicker({ className }: { className?: string }) {
  const { locale, extra, setLocale, setExtra, L } = useI18n();
  const current = extra ?? locale;
  const options: Array<{ value: "ar" | "en" | ExtraLang; label: string }> = [
    { value: "ar", label: "العربية" },
    { value: "en", label: "English" },
    { value: "ur", label: EXTRA_LANGS.ur.name },
    { value: "hi", label: EXTRA_LANGS.hi.name },
  ];
  const pick = (v: (typeof options)[number]["value"]) => (v === "ur" || v === "hi" ? setExtra(v) : setLocale(v));
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-sm", className)} data-testid="extra-lang">
      <span className="flex items-center gap-1.5 text-muted-foreground"><Languages className="size-4" aria-hidden />{L("لغة الواجهة", "Interface language")}</span>
      <div role="radiogroup" aria-label={L("لغة الواجهة", "Interface language")} className="flex flex-wrap gap-1">
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={current === o.value} lang={o.value} data-testid={`lang-${o.value}`}
            onClick={() => pick(o.value)}
            className={cn("rounded-full border px-3 py-1 transition", current === o.value ? "border-primary bg-primary/10 font-medium" : "border-border hover:bg-muted")}>
            {o.label}
          </button>
        ))}
      </div>
      {extra && <span className="w-full text-xs text-muted-foreground">{L("", "Some pages are still in English.")}</span>}
    </div>
  );
}
