import { useI18n } from "@/i18n";

export type OrgNames = { name: string; nameAr?: string | null; nameEn?: string | null };

/** A company's name in the UI language, falling back to the other language and then the legacy single name. */
export function orgName(o: OrgNames | null | undefined, locale: string): string {
  if (!o) return "";
  return (locale === "ar" ? o.nameAr || o.nameEn : o.nameEn || o.nameAr) || o.name;
}

export function useOrgName() {
  const { locale } = useI18n();
  return (o: OrgNames | null | undefined) => orgName(o, locale);
}
