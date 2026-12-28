/** How a request looks in a list: its icon, how many offers, and where it stands. Pure: tested in requestLook.test.ts. */
type L = (ar: string, en: string) => string;

const ICONS: [RegExp, string][] = [
  [/مكي[ّ]?ف|تكييف|\bA\/?C\b|\bHVAC\b|air.?condition/i, "air-conditioner"],
  [/نقل|شحن|توصيل|\bmov(e|ing)\b|transport|deliver/i, "truck-outline"],
  [/تنظيف|نظاف|clean/i, "broom"],
  [/سباك|تسر[ّ]?ب|مواسير|plumb|leak/i, "pipe-wrench"],
  [/كهرب|إنارة|electric|lighting/i, "lightning-bolt-outline"],
  [/صبغ|دهان|طلاء|paint/i, "format-paint"],
  [/عزل|waterproof|insulat|\broof/i, "home-roof"],
  [/حشرات|pest/i, "bug-outline"],
  [/حديق|زراع|garden|landscap/i, "flower-outline"],
  [/مسبح|\bpool/i, "pool"],
  [/أثاث|نجار|furnitur|carpent/i, "sofa-outline"],
  [/كاميرا|مراقبة|cctv|camera/i, "cctv"],
  [/تقني|برمج|حاسوب|كمبيوتر|\bIT\b|software|laptop/i, "laptop"],
  [/سيار|مركب|\bcar\b|vehicle/i, "car-outline"],
  [/سقال|بناء|مقاول|scaffold|construct|building work/i, "hammer-wrench"],
  [/طباع|print/i, "printer-outline"],
];
const BY_TYPE: Record<string, string> = { supply: "package-variant-closed", rental: "calendar-clock", recurring: "calendar-sync-outline", tender: "gavel" };

export const requestIcon = (r: { title: string; requestType?: string | null }) => ICONS.find(([re]) => re.test(r.title))?.[1] ?? BY_TYPE[r.requestType ?? ""] ?? "clipboard-text-outline";

/** Arabic counts change with the number: one, two, 3–10, then 11 and up. */
export function offersCount(n: number, L: L): string {
  const ar = n === 0 ? "لا عروض حتى الآن" : n === 1 ? "عرض واحد حتى الآن" : n === 2 ? "عرضان حتى الآن" : n % 100 >= 3 && n % 100 <= 10 ? `${n} عروض حتى الآن` : n % 100 >= 11 ? `${n} عرضاً حتى الآن` : `${n} عرض حتى الآن`;
  return L(ar, n === 0 ? "No offers yet" : n === 1 ? "1 offer so far" : `${n} offers so far`);
}

export type Stage = { text: string; tone: "neutral" | "mint" | "warn" } | null;
/** The words for a request that still collects or compares offers; null: use the request's own status. */
export function offerStage(r: { status: string; quotesCount: number }, L: L): Stage {
  if (r.status === "published") return r.quotesCount > 0 ? { text: L("قيد استقبال العروض", "Receiving offers"), tone: "mint" } : { text: L("بانتظار العروض", "Waiting for offers"), tone: "neutral" };
  if (r.status === "closed" && r.quotesCount > 0) return { text: L("بانتظار اختيارك", "Waiting for your choice"), tone: "warn" };
  return null;
}
/** Still needs following: not a draft and not over. */
export const isCurrent = (status: string) => ["pending_approval", "published", "closed", "awarded", "partially_awarded", "in_progress", "disputed"].includes(status);
