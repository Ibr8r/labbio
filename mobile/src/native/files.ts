import * as DocumentPicker from "expo-document-picker";
import { Directory, File, Paths, UploadType } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import * as Sharing from "expo-sharing";
import { API_URL } from "@/api/config";
import { fileLink, requestHeaders } from "@/api/session";
import { safeName, siteFileId, type SavedFile } from "@/lib/site";

export type Picked = { uri: string; mime: string };
export const MAX_BYTES = 10 * 1024 * 1024; // the server's limit per file
const MAX_SIDE = 2000;
const DOCS = ["application/pdf", "text/csv", "text/plain", "application/zip", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.presentationml.presentation"];

/** Phone photos (often HEIC, which the server refuses) become a JPEG of a sensible size. This also drops the photo's GPS data. */
async function toJpeg(a: { uri: string; width: number; height: number }): Promise<Picked> {
  const ctx = ImageManipulator.manipulate(a.uri);
  if (Math.max(a.width, a.height) > MAX_SIDE) ctx.resize(a.width >= a.height ? { width: MAX_SIDE } : { height: MAX_SIDE });
  const image = await ctx.renderAsync();
  const out = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
  return { uri: out.uri, mime: "image/jpeg" };
}

/** null: cancelled. "denied": camera permission refused. */
export async function pick(from: "camera" | "photos" | "files"): Promise<Picked | null | "denied"> {
  if (from === "files") {
    const r = await DocumentPicker.getDocumentAsync({ type: DOCS, copyToCacheDirectory: true });
    return r.canceled ? null : { uri: r.assets[0].uri, mime: r.assets[0].mimeType ?? "application/octet-stream" };
  }
  if (from === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) return "denied";
  const r = from === "camera" ? await ImagePicker.launchCameraAsync({ mediaTypes: ["images"] }) : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"] });
  return r.canceled ? null : toJpeg(r.assets[0]);
}

export async function uploadRequestFile(requestId: string, f: Picked, onProgress: (ratio: number) => void) {
  const file = new File(f.uri);
  if (file.size > MAX_BYTES) throw new Error("File exceeds the 10 MB limit");
  const r = await file.upload(`${API_URL}/api/files`, {
    uploadType: UploadType.MULTIPART,
    fieldName: "files",
    mimeType: f.mime,
    parameters: { context: "request", requestId },
    headers: requestHeaders(),
    onProgress: (p) => onProgress(p.totalBytes > 0 ? p.bytesSent / p.totalBytes : 0),
  });
  if (r.status !== 200) {
    let msg = `Upload failed (${r.status})`;
    try { msg = (JSON.parse(r.body) as { error?: string }).error ?? msg; } catch { /* not JSON */ }
    throw new Error(msg);
  }
}

/** Downloads into the app's cache, then opens the phone's own viewer / share sheet. */
export async function openPrivateFile(id: string, name: string, mime: string) {
  const dir = new Directory(Paths.cache, "labbio-files");
  dir.create({ intermediates: true, idempotent: true });
  const target = new File(dir, safeName(name));
  const file = await File.downloadFileAsync(await fileLink(id), target, { idempotent: true });
  await Sharing.shareAsync(file.uri, { mimeType: mime });
}

/** A private file or PDF a page of the site links to. Files go through a short-lived link; PDFs come from our own server. */
export async function openSiteFile(url: string) {
  const dir = new Directory(Paths.cache, "labbio-files");
  dir.create({ intermediates: true, idempotent: true });
  const id = siteFileId(url);
  // an address that already carries its own signature is fetched as it is
  // into the folder, so the server's own file name is kept
  const file = id
    ? await File.downloadFileAsync(await fileLink(id), dir, { idempotent: true })
    : await File.downloadFileAsync(url, dir, { idempotent: true, headers: url.startsWith(`${API_URL}/api/pdf/`) ? requestHeaders() : undefined });
  await Sharing.shareAsync(file.uri);
}

/** A file a page made itself (an export). */
export async function shareData(f: SavedFile) {
  const dir = new Directory(Paths.cache, "labbio-files");
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, safeName(f.name));
  file.create({ overwrite: true });
  file.write(f.data, { encoding: "base64" });
  await Sharing.shareAsync(file.uri, { mimeType: f.mime.split(";")[0] });
}

/** Files opened in the app do not outlive the session. */
export function clearDownloads() {
  const dir = new Directory(Paths.cache, "labbio-files");
  if (dir.exists) dir.delete();
}
