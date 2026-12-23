import { COOKIE_NAME } from "@shared/const";
import { requestAccountHeader } from "./requestAccount";

/** Auth headers for plain fetch() calls (PDF/upload endpoints). Cookie is primary; bearer is the Preview fallback. */
export function authHeaders(): Record<string, string> {
  try {
    const raw = sessionStorage.getItem("manus-cookie");
    if (raw) {
      const prefix = `${COOKIE_NAME}=`;
      const pair = raw.split(";").find((s) => s.trim().startsWith(prefix));
      const token = pair?.trim().slice(prefix.length);
      if (token) return { ...requestAccountHeader(), Authorization: `Bearer ${token}` };
    }
  } catch {
    /* ignore */
  }
  // the open account (provider / merchant), so files are attached to that account's profile
  return requestAccountHeader();
}

export type UploadContext = "request" | "quotation" | "message" | "verification" | "dispute" | "delivery" | "portfolio" | "logo" | "tender";

export type UploadedFile = { id: string; name: string; mime: string; size: number; warning?: string };

export async function uploadFiles(
  files: File[],
  ctx: { context: UploadContext; requestId?: string; quotationId?: string; messageId?: string; conversationId?: string; disputeId?: string; docType?: string; note?: string; orgId?: string; projectId?: string },
): Promise<UploadedFile[]> {
  const fd = new FormData();
  for (const f of files) fd.append("files", f);
  fd.append("context", ctx.context);
  for (const k of ["requestId", "quotationId", "messageId", "conversationId", "disputeId", "docType", "note", "orgId", "projectId"] as const) {
    const v = ctx[k];
    if (v) fd.append(k, v);
  }
  const res = await fetch("/api/files", { method: "POST", body: fd, credentials: "include", headers: authHeaders() });
  const body = (await res.json().catch(() => ({}))) as { files?: UploadedFile[]; error?: string };
  if (!res.ok) throw new Error(body.error || `Upload failed (${res.status})`);
  return body.files ?? [];
}

/** Open a private file through the authorized download endpoint. */
export function fileUrl(id: string) {
  return `/api/files/${id}`;
}

export function pdfUrl(kind: "quotation" | "contract" | "invoice" | "receipt", id: string, locale: "ar" | "en") {
  return `/api/pdf/${kind}/${id}?locale=${locale}`;
}

/** Authenticated blob download (PDF endpoints need the session). Falls back to a new tab if fetch fails. */
export async function openPdf(url: string) {
  try {
    const res = await fetch(url, { credentials: "include", headers: authHeaders() });
    if (!res.ok) throw new Error(String(res.status));
    const blob = await res.blob();
    const u = URL.createObjectURL(blob);
    window.open(u, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(u), 60_000);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}
