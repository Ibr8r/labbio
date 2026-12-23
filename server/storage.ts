// File storage (two spaces: public/ and private/), on one of three stores, chosen in this order:
//   1. S3_BUCKET set          -> your own S3-compatible bucket (storageS3.ts)
//   2. LOCAL_STORAGE_DIR set  -> the server's own disk (storageLocal.ts)
//   3. MANUS_API_URL + MANUS_API_KEY -> the Manus storage gateway (only when hosted on Manus)
// - Public assets: storagePutPublic() -> stored under public/..., served at /files/public/...
// - Private assets: storagePutPrivate() -> stored under private/... (never served by path);
//   persist only the object key in DB and issue short-lived signed URLs via storageGetSignedUrl(key, 300)
//   after authenticating & authorizing the end-user in your backend.

import { ENV } from "./_core/env";
import { s3Configured, s3Put, s3SignedGet } from "./storageS3";
import { localConfigured, localPut, localSignedGet } from "./storageLocal";

/** Where files are served by path (public/ only). The old /manus-storage/ path keeps working for stored links. */
export const FILES_PATH = "/files";

function getForgeConfig() {
  const forgeUrl = ENV.forgeApiUrl;
  const forgeKey = ENV.forgeApiKey;

  if (!forgeUrl || !forgeKey) {
    throw new Error(
      "File storage is not configured: set S3_BUCKET or LOCAL_STORAGE_DIR",
    );
  }

  return { forgeUrl: forgeUrl.replace(/\/+$/, ""), forgeKey };
}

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
  // own bucket (AWS S3 or any S3-compatible store), else the server's disk, else the Manus gateway
  if (s3Configured()) {
    await s3Put(key, data, contentType);
    return { key, url: `${FILES_PATH}/${key}` };
  }
  if (localConfigured()) {
    await localPut(key, data, contentType);
    return { key, url: `${FILES_PATH}/${key}` };
  }
  const { forgeUrl, forgeKey } = getForgeConfig();

  // 1. Get presigned PUT URL from Forge
  const presignUrl = new URL("v1/storage/presign/put", forgeUrl + "/");
  presignUrl.searchParams.set("path", key);

  const presignResp = await fetch(presignUrl, {
    headers: { Authorization: `Bearer ${forgeKey}` },
  });

  if (!presignResp.ok) {
    const msg = await presignResp.text().catch(() => presignResp.statusText);
    throw new Error(`Storage presign failed (${presignResp.status}): ${msg}`);
  }

  const { url: s3Url } = (await presignResp.json()) as { url: string };
  if (!s3Url) throw new Error("Forge returned empty presign URL");

  // 2. PUT file directly to S3
  const blob =
    typeof data === "string"
      ? new Blob([data], { type: contentType })
      : new Blob([data as any], { type: contentType });

  const uploadResp = await fetch(s3Url, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: blob,
  });

  if (!uploadResp.ok) {
    throw new Error(`Storage upload to S3 failed (${uploadResp.status})`);
  }

  return { key, url: `${FILES_PATH}/${key}` };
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
 * `expiresSeconds` is clamped to Forge's valid range `[60, 3600]` seconds when provided.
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
  const { forgeUrl, forgeKey } = getForgeConfig();

  const getUrl = new URL("v1/storage/presign/get", forgeUrl + "/");
  getUrl.searchParams.set("path", key);
  if (
    typeof expiresSeconds === "number" &&
    Number.isFinite(expiresSeconds) &&
    expiresSeconds > 0
  ) {
    const clamped = Math.min(3600, Math.max(60, Math.floor(expiresSeconds)));
    getUrl.searchParams.set("expires", String(clamped));
  }

  const resp = await fetch(getUrl, {
    headers: { Authorization: `Bearer ${forgeKey}` },
  });

  if (!resp.ok) {
    const msg = await resp.text().catch(() => resp.statusText);
    throw new Error(`Storage signed URL failed (${resp.status}): ${msg}`);
  }

  const { url } = (await resp.json()) as { url: string };
  if (!url) throw new Error("Storage did not return a download URL");
  return url;
}
