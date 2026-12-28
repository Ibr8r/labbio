/**
 * Smart request draft kept on this device until the person signs in and saves or publishes it.
 *
 * - Text and choices: localStorage, one draft at a time, removed after DRAFT_TTL_DAYS (stated in the UI).
 * - Files and the voice note: IndexedDB (blobs), under the same clientRef; never sent anywhere before sign-in.
 * - clientRef is the request's idempotency key on the server (request.saveDraft / publish), so a retry, a refresh
 *   or a second click after sign-in returns the same request instead of creating another.
 */
export const DRAFT_TTL_DAYS = 7;
const KEY = "labbio-smart-draft";
const DB_NAME = "labbio-smart";
const STORE = "blobs";

export type SmartKind = "service" | "supply" | "procurement";
/** "company" and "audience" are the company purchase flow's own steps (company details, who may offer) */
export type SmartStep = "write" | "understand" | "questions" | "company" | "audience" | "review";
export type DraftFile = { key: string; name: string; size: number; type: string };
export type DraftCandidate = { id: string; nameAr: string; nameEn: string; path: string; breadcrumb: Array<{ id: string; nameAr: string; nameEn: string }> };

export type SmartDraft = {
  v: 1;
  clientRef: string;
  kind: SmartKind | null;
  text: string;
  step: SmartStep;
  /** filled from intake.understand; every value stays editable */
  title: string;
  categoryId: string | null;
  candidates: DraftCandidate[];
  requestType: "service" | "recurring" | "supply" | "rental";
  /** the request kind the person chose (purchase, rental with installation…); decides requestType */
  requestKind?: import("@shared/requestTypes").RequestKind;
  emirateCode: string;
  city: string;
  quantity: string;
  unit: string;
  startDate: string; // YYYY-MM-DD
  urgent: boolean;
  budget: string;
  budgetVisible: boolean;
  warrantyMonths: string;
  specs: string;
  area: string;
  /** answers to the smart questions by question key ("materials", "field:units" …), "unknown" for «لا أعرف» */
  answers: Record<string, string>;
  /** category field answers by fieldId */
  fieldValues: Record<string, string | number | boolean>;
  buyerOrgId: string;
  competitionMode: "rfq" | "sealed";
  files: DraftFile[];
  voice: { key: string; seconds: number; type: string } | null;
  rentalPeriod: { value: number; unit: "day" | "week" | "month" | "year" } | null;
  /** items read from a BOQ file and kept by the person (replace the single item) */
  items: Array<{ description: string; quantity: string; unit: string; specs: string }>;
  /** invite-only request: only these favourite providers (user ids) see it; absent on older drafts = open to matching providers */
  invite?: { userIds: number[] } | null;
  /** company tender: saved as a draft and continued in the tender settings instead of being published (absent on older drafts) */
  tender?: boolean;
  /** company purchase request: what was chosen first, and where the request sits inside the company (absent on older drafts) */
  companyType?: "single" | "items" | "tender";
  /** the person said who the request is for (themselves or a company), or where they started made it clear */
  decided?: boolean;
  branchId?: string;
  costCenterId?: string;
  internalRef?: string;
  /** a saved site of the person («مواقعي»): fills the place, and providers see its type and size (absent on older drafts) */
  siteId?: string;
  /** urgent request: offers within this many hours (2, 4 or 6), sent at once to available providers; 0 or absent = normal */
  emergencyHours?: number;
  /** the type card the person chose first (absent on older drafts and with «لست متأكداً»: the reading suggests it) */
  typeChosen?: boolean;
  /** the card chosen at the start (shown in the heading and used for the next step) */
  startCard?: StartCard;
  /** how offers are gathered: best price (default), urgent, with neighbours, or (company) a reverse auction */
  how?: "best" | "urgent" | "group" | "auction";
  /** with neighbours: my own units and how long to wait before the request publishes by itself */
  group?: { units: number; waitHours: 24 | 48 | 72 } | null;
  /** what to do once the person is back from sign-in */
  pendingAction: "save" | "publish" | "professional" | "tender" | "group" | null;
  /** the server request once saved (after sign-in) */
  requestId: string | null;
  uploadedIds: Record<string, string>; // file key → attachment id
  savedAt: string;
  expiresAt: string;
};

/** The cards at the start of a request. Personal: once, maintenance, products, rental, a provider I know, not sure.
 * Company: service/works, maintenance contract, supply, phased project, rental, formal (RFQ, RFP, tender), not sure. */
export type StartCard = "service" | "recurring" | "supply" | "rental" | "favorites" | "phased" | "rfq" | "rfp" | "tender" | "unsure";

export function newClientRef(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `sr-${Date.now().toString(36)}-${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export function emptyDraft(kind: SmartKind | null = null): SmartDraft {
  const now = new Date();
  return {
    v: 1, clientRef: newClientRef(), kind, text: "", step: "write", title: "", categoryId: null, candidates: [],
    requestType: kind === "supply" ? "supply" : "service", emirateCode: "", city: "", quantity: "", unit: "", startDate: "", urgent: false,
    budget: "", budgetVisible: false, warrantyMonths: "", specs: "", area: "", answers: {}, fieldValues: {}, buyerOrgId: "", competitionMode: "rfq",
    files: [], voice: null, rentalPeriod: null, items: [], pendingAction: null, requestId: null, uploadedIds: {},
    savedAt: now.toISOString(), expiresAt: new Date(now.getTime() + DRAFT_TTL_DAYS * 86_400_000).toISOString(),
  };
}

export function loadDraft(now = Date.now()): SmartDraft | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const d = JSON.parse(raw) as SmartDraft;
    if (d?.v !== 1 || typeof d.clientRef !== "string") return null;
    if (Date.parse(d.expiresAt) < now) {
      void clearDraft(d);
      return null;
    }
    return { ...emptyDraft(d.kind), ...d };
  } catch {
    return null;
  }
}

/** Saving keeps the original expiry: a draft lives DRAFT_TTL_DAYS from when it was started. */
export function saveDraft(d: SmartDraft): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...d, savedAt: new Date().toISOString() }));
    return true;
  } catch {
    return false;
  }
}

export async function clearDraft(d?: SmartDraft | null) {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
  if (d) await Promise.all([...d.files.map((f) => deleteBlob(f.key)), d.voice ? deleteBlob(d.voice.key) : Promise.resolve()]);
}

/* ------------------------------------------------------------ IndexedDB blobs */

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = run(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export async function putBlob(key: string, blob: Blob): Promise<boolean> {
  try {
    await tx("readwrite", (s) => s.put(blob, key));
    return true;
  } catch {
    return false;
  }
}

export async function getBlob(key: string): Promise<Blob | null> {
  try {
    return ((await tx("readonly", (s) => s.get(key))) as Blob | undefined) ?? null;
  } catch {
    return null;
  }
}

export async function deleteBlob(key: string): Promise<void> {
  try {
    await tx("readwrite", (s) => s.delete(key));
  } catch {
    /* already gone */
  }
}
