import type { Express } from "express";
import { ENV } from "./env";
import { s3Configured } from "../storageS3";
import { storageGetSignedUrl } from "../storage";
import { localConfigured, registerLocalFileRoute, sendLocalFile } from "../storageLocal";

function isStorageGatewayKeyAllowed(rawKey: string, modeRaw: string | undefined): boolean {
  if (!rawKey) return false;
  let current = rawKey;
  for (let i = 0; i < 3; i++) {
    let decoded = current;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return false;
    }
    const cleaned = decoded.replace(/^\/+/, "");
    if (!cleaned || cleaned.includes("\\") || cleaned.includes("\0")) return false;
    const segs = cleaned.split("/");
    if (segs.some((seg) => !seg || seg === "." || seg === "..")) return false;
    if (segs[0].toLowerCase() === "private") return false;
    if (decoded === current) break;
    current = decoded;
  }
  const normalized = current.replace(/^\/+/, "");
  const mode = (modeRaw ?? "").trim() || (s3Configured() || localConfigured() ? "strict_public_only" : "");
  if (mode === "") return false;
  if (mode === "strict_public_only") return normalized.startsWith("public/");
  return false;
}

/** Public files by path at /files/*; /manus-storage/* is the older path of the same files (links already stored keep working). */
export function registerStorageProxy(app: Express) {
  registerLocalFileRoute(app);
  app.get(["/files/*", "/manus-storage/*"], async (req, res) => {
    const key = (req.params as Record<string, string>)[0];
    if (!key) {
      res.status(400).send("Missing storage key");
      return;
    }
    if (!isStorageGatewayKeyAllowed(key, process.env.MANUS_STORAGE_GATEWAY_MODE)) {
      res.set("Cache-Control", "no-store");
      res.status(404).send("Not Found");
      return;
    }

    if (localConfigured() && !s3Configured()) {
      try { return await sendLocalFile(res, key); } catch (err) { console.error("[StorageProxy] local failed:", err); return res.status(500).send("Storage error"); }
    }

    if (s3Configured()) {
      try {
        res.set("Cache-Control", "no-store");
        return res.redirect(307, await storageGetSignedUrl(key, 300));
      } catch (err) {
        console.error("[StorageProxy] s3 failed:", err);
        return res.status(502).send("Storage backend error");
      }
    }

    if (!ENV.forgeApiUrl || !ENV.forgeApiKey) {
      res.status(500).send("Storage proxy not configured");
      return;
    }

    try {
      const forgeUrl = new URL(
        "v1/storage/presign/get",
        ENV.forgeApiUrl.replace(/\/+$/, "") + "/",
      );
      forgeUrl.searchParams.set("path", key);

      const forgeResp = await fetch(forgeUrl, {
        headers: { Authorization: `Bearer ${ENV.forgeApiKey}` },
      });

      if (!forgeResp.ok) {
        const body = await forgeResp.text().catch(() => "");
        console.error(`[StorageProxy] forge error: ${forgeResp.status} ${body}`);
        res.status(502).send("Storage backend error");
        return;
      }

      const { url } = (await forgeResp.json()) as { url: string };
      if (!url) {
        res.status(502).send("Empty signed URL from backend");
        return;
      }

      res.set("Cache-Control", "no-store");
      res.redirect(307, url);
    } catch (err) {
      console.error("[StorageProxy] failed:", err);
      res.status(502).send("Storage proxy error");
    }
  });
}
