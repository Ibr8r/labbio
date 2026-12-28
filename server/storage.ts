// File storage (two spaces: public/ and private/), on one of three stores, chosen in this order (neither set: uploads are refused with a clear error):
//   1. S3_BUCKET set          -> your own S3-compatible bucket (storageS3.ts)
//   2. LOCAL_STORAGE_DIR set  -> the server's own disk (storageLocal.ts)
// - Public assets: storagePutPublic() -> stored under public/..., served at /files/public/...
// - Private assets: storagePutPrivate() -> stored under private/... (never served by path);
//   persist only the object key in DB and issue short-lived signed URLs via storageGetSignedUrl(key, 300)
//   after authenticating & authorizing the end-user in your backend.

import { s3Configured, s3Put, s3SignedGet } from "./storageS3";
import fsp from "node:fs/promises";
import { localConfigured, localPathFor, localPut, localSignedGet } from "./storageLocal";

/** Where files are served by path (public/ only). An older path for the same files keeps working for links already stored (storageProxy). */
export const FILES_PATH = "/files";

const NOT_CONFIGURED = "File storage is not configured: set S3_BUCKET or LOCAL_STORAGE_DIR";

function normalizeKey(relKey: string): string {
  return relKey.replace(/^\/+/, "");
}

function ensureSpacePrefix(relKey: string, prefix: "public/" | "private/"): string {
  const normalized = normalizeKey(relKey);
  if (normalized.startsWith(prefix)) return normalized;
  if (normalized.startsWith("public/") || normalized.startsWith("private/")) {
    throw new Error(`Storage key "${normalized}" conflicts with target space "${prefix}"`);
  }
  return `${prefix}${normalized}`;
}

function appendHashSuffix(relKey: string): string {
  const hash = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const lastDot = relKey.lastIndexOf(".");
  if (lastDot === -1) return `${relKey}_${hash}`;
  return `${relKey.slice(0, lastDot)}_${hash}${relKey.slice(lastDot)}`;
}

/**
 * @deprecated Prefer `storagePutPublic()` for publicly deliverable assets or
 * `storagePutPrivate()` for access-controlled files. Bare keys without a
 * `public/` prefix return `404` on `/files/*` under `strict_public_only`
 * and remain publicly reachable under `legacy_all`.
 */
export async function storagePut(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
): Promise<{ key: string; url: string }> {
  const key = appendHashSuffix(normalizeKey(relKey));
  // own bucket (AWS S3 or any S3-compatible store), else the server's disk
  if (s3Configured()) {
    await s3Put(key, data, contentType);
    return { key, url: `${FILES_PATH}/${key}` };
  }
  if (localConfigured()) {
    await localPut(key, data, contentType);
    return { key, url: `${FILES_PATH}/${key}` };
  }
  throw new Error(NOT_CONFIGURED);
}

/**
 * Upload a publicly deliverable asset under `public/`.
 * Returns `{ key, url }` where `url` is `/files/public/...`.
 */
export async function storagePutPublic(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
): Promise<{ key: string; url: string }> {
  return storagePut(ensureSpacePrefix(relKey, "public/"), data, contentType);
}

/**
 * Upload an access-controlled private file under `private/`.
 * Returns `{ key }` only — `/files/private/*` is permanently blocked (404).
 * Store `key` in your DB and issue short-lived URLs via `storageGetSignedUrl(key, 300)`
 * after authorizing the requesting user in your backend.
 */
export async function storagePutPrivate(
  relKey: string,
  data: Buffer | Uint8Array | string,
  contentType = "application/octet-stream",
): Promise<{ key: string }> {
  const { key } = await storagePut(ensureSpacePrefix(relKey, "private/"), data, contentType);
  return { key };
}

/**
 * @deprecated Prefer rendering `/files/public/...` returned by
 * `storagePutPublic()` for public assets, or issuing a short-lived URL via
 * `storageGetSignedUrl(key, 300)` after backend authorization for `private/` files.
 */
export async function storageGet(relKey: string): Promise<{ key: string; url: string }> {
  const key = normalizeKey(relKey);
  return { key, url: `${FILES_PATH}/${key}` };
}

/**
 * Issue a temporary signed download URL.
 * `expiresSeconds` is clamped to the range `[60, 3600]` seconds when provided.
 */
export async function storageGetSignedUrl(
  relKey: string,
  expiresSeconds?: number,
): Promise<string> {
  const key = normalizeKey(relKey);
  if (s3Configured()) {
    const secs = typeof expiresSeconds === "number" && Number.isFinite(expiresSeconds) && expiresSeconds > 0 ? Math.min(3600, Math.max(60, Math.floor(expiresSeconds))) : 300;
    return s3SignedGet(key, secs);
  }
  if (localConfigured()) {
    const secs = typeof expiresSeconds === "number" && Number.isFinite(expiresSeconds) && expiresSeconds > 0 ? Math.min(3600, Math.max(60, Math.floor(expiresSeconds))) : 300;
    return localSignedGet(key, secs);
  }
  throw new Error(NOT_CONFIGURED);
}

/**
 * AUD-1: whether a stored file is really there, so a record that points at a lost file (uploaded before the demo had a
 * volume) does not make every page ask for it. Only the local store can be checked cheaply; S3 and the proxy answer true.
 */
export async function storageHas(relKey: string | null | undefined): Promise<boolean> {
  if (!relKey) return false;
  if (s3Configured() || !localConfigured()) return true;
  const p = localPathFor(relKey);
  if (!p) return false;
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}
