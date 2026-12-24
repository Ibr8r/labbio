import { REQUEST_KIND_INFO, REQUEST_KINDS, typeForKind, type RequestKind } from "@shared/requestTypes";

/** The request's kind in the reader's language (purchase with installation…), or its type when no kind was chosen. */
export function requestKindLabel(r: { requestType: string; requestKind?: string | null }, t: (k: string) => string, L: (ar: string, en: string) => string): string {
  const k = r.requestKind as RequestKind | null | undefined;
  if (k && (REQUEST_KINDS as readonly string[]).includes(k) && typeForKind(k) === r.requestType) {
    const info = REQUEST_KIND_INFO[k];
    return info.includesAr ? `${L(info.ar, info.en)} — ${L(info.includesAr, info.includesEn ?? "")}` : L(info.ar, info.en);
  }
  return t(`type.${r.requestType}`);
}
