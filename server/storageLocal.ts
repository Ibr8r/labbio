/**
 * File storage on the server's own disk, for hosting without any outside storage service.
 * Used when LOCAL_STORAGE_DIR is set and S3 is not. Objects keep the same keys as the other stores
 * (public/..., private/...), so files can later be copied to S3 unchanged.
 *
 *   LOCAL_STORAGE_DIR   folder for the files (on Railway: a mounted volume, or files are lost on redeploy)
 *
 * Private files are never listed or served by path: every read goes through a short-lived link signed with
 * the session secret, issued after the app's own checks (same rule as S3 signed links).
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Express, Response } from "express";
import { ENV } from "./_core/env";

export const LOCAL_FILES_ROUTE = "/api/files";

export function localConfigured(): boolean {
  return Boolean(process.env.LOCAL_STORAGE_DIR?.trim());
}

const root = () => path.resolve(process.env.LOCAL_STORAGE_DIR!.trim());

/** The file path for a key, or null when the key could leave the storage folder. */
export function localPathFor(key: string): string | null {
  const k = key.replace(/^\/+/, "");
  if (!k || k.includes("\\") || k.includes("\0")) return null;
  const segs = k.split("/");
  if (segs.some((seg) => !seg || seg === "." || seg === "..")) return null;
  const base = root();
  const full = path.resolve(base, ...segs);
  return full.startsWith(base + path.sep) ? full : null;
}

export async function localPut(key: string, data: Buffer | Uint8Array | string, contentType: string): Promise<void> {
  const file = localPathFor(key);
  if (!file) throw new Error("Invalid storage key");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof data === "string" ? Buffer.from(data) : data);
  await fs.writeFile(`${file}.type`, contentType.slice(0, 200));
}

const signFor = (key: string, exp: number) => {
  if (!ENV.cookieSecret) throw new Error("SESSION_SECRET is not configured");
  return crypto.createHmac("sha256", ENV.cookieSecret).update(`file:${key}:${exp}`).digest("base64url");
};

/** A link valid for `seconds` that serves one file. */
export function localSignedGet(key: string, seconds: number): string {
  const k = key.replace(/^\/+/, "");
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return `${LOCAL_FILES_ROUTE}/${k.split("/").map(encodeURIComponent).join("/")}?e=${exp}&s=${signFor(k, exp)}`;
}

/** Types a browser may show inline; anything else downloads, so an uploaded page can never run on this site. */
const INLINE = /^(image\/(png|jpe?g|gif|webp|avif)|application\/pdf|audio\/[\w.+-]+|video\/(mp4|webm)|text\/plain)$/i;

export async function sendLocalFile(res: Response, key: string): Promise<void> {
  const file = localPathFor(key);
  const st = file ? await fs.stat(file).catch(() => null) : null;
  if (!file || !st?.isFile()) { res.status(404).send("Not Found"); return; }
  const type = (await fs.readFile(`${file}.type`, "utf8").catch(() => "")) || "application/octet-stream";
  res.set({
    "Content-Type": type,
    "Content-Length": String(st.size),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    "Content-Disposition": INLINE.test(type) ? "inline" : "attachment",
    "Cache-Control": key.startsWith("public/") ? "public, max-age=3600" : "private, no-store",
  });
  res.send(await fs.readFile(file));
}

export function registerLocalFileRoute(app: Express) {
  app.get(`${LOCAL_FILES_ROUTE}/*`, async (req, res) => {
    if (!localConfigured()) { res.status(404).send("Not Found"); return; }
    const key = String((req.params as Record<string, string>)[0] ?? "");
    const exp = Number(req.query.e);
    const sig = String(req.query.s ?? "");
    let ok = false;
    try {
      const want = Buffer.from(signFor(key, exp));
      const got = Buffer.from(sig);
      ok = Number.isFinite(exp) && exp >= Date.now() / 1000 && want.length === got.length && crypto.timingSafeEqual(want, got);
    } catch { ok = false; }
    if (!ok) { res.set("Cache-Control", "no-store"); res.status(403).send("This link has expired"); return; }
    try { await sendLocalFile(res, key); } catch (err) { console.error("[LocalStorage] read failed:", err); res.status(500).send("Storage error"); }
  });
}
