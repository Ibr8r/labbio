import type { Express } from "express";
import { s3Configured } from "../storageS3";
import { storageGetSignedUrl } from "../storage";
import { localConfigured, registerLocalFileRoute, sendLocalFile } from "../storageLocal";

function isStorageGatewayKeyAllowed(rawKey: string): boolean {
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
  // only public/ files are served by path, and only once a store is configured
  if (!s3Configured() && !localConfigured()) return false;
  return normalized.startsWith("public/");
}

/** Public files by path at /files/*; the second path is an older path of the same files (links already stored keep working). */
export function registerStorageProxy(app: Express) {
  registerLocalFileRoute(app);
  app.get(["/files/*", "/manus-storage/*"], async (req, res) => {
    const key = (req.params as Record<string, string>)[0];
    if (!key) {
      res.status(400).send("Missing storage key");
      return;
    }
    if (!isStorageGatewayKeyAllowed(key)) {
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

    res.status(500).send("File storage is not configured");
  });
}
