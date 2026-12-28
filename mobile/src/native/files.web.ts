import { API_URL } from "@/api/config";
import { fileLink, requestHeaders } from "@/api/session";

/** Browser preview for development only. */
export type Picked = { uri: string; mime: string; file: Blob; name: string };
export function pick(_from: string): Promise<Picked | null | "denied"> {
  return new Promise((done) => {
    const i = document.createElement("input");
    i.type = "file";
    i.onchange = () => { const f = i.files?.[0]; done(f ? { uri: "", mime: f.type, file: f, name: f.name } : null); };
    i.oncancel = () => done(null);
    i.click();
  });
}
export async function uploadRequestFile(requestId: string, f: Picked, onProgress: (r: number) => void) {
  const fd = new FormData();
  fd.append("files", f.file, f.name);
  fd.append("context", "request");
  fd.append("requestId", requestId);
  const r = await fetch(`${API_URL}/api/files`, { method: "POST", body: fd, headers: requestHeaders() });
  if (!r.ok) throw new Error(((await r.json()) as { error?: string }).error ?? "Upload failed");
  onProgress(1);
}
export async function openPrivateFile(id: string, name: string, _mime: string) {
  const r = await fetch(await fileLink(id));
  if (!r.ok) throw new Error(`Download failed (${r.status})`);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await r.blob());
  a.download = name;
  a.click();
}
export function clearDownloads() {}
