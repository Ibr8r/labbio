import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labbio-files-"));
let base = "";
let close: () => void = () => {};

beforeAll(async () => {
  process.env.LOCAL_STORAGE_DIR = dir;
  process.env.SESSION_SECRET = "test-secret-for-local-files-0123456789";
  delete process.env.S3_BUCKET;
  const { registerStorageProxy } = await import("./_core/storageProxy");
  const app = express();
  registerStorageProxy(app);
  const server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(() => { close(); fs.rmSync(dir, { recursive: true, force: true }); delete process.env.LOCAL_STORAGE_DIR; });

describe("file storage on the server's own disk", () => {
  it("keeps private files behind short signed links and serves public files by path", async () => {
    const { storagePutPrivate, storagePutPublic, storageGetSignedUrl } = await import("./storage");
    const { key } = await storagePutPrivate("docs/licence.pdf", Buffer.from("%PDF-1.4 test"), "application/pdf");
    expect(key).toMatch(/^private\/docs\/licence_[0-9a-f]{8}\.pdf$/);
    expect(fs.existsSync(path.join(dir, key))).toBe(true);

    const link = await storageGetSignedUrl(key, 300);
    expect(link).toMatch(/^\/api\/files\/private\//);
    const ok = await fetch(base + link);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("application/pdf");
    expect(await ok.text()).toBe("%PDF-1.4 test");

    // a changed signature, a changed key or no signature: refused
    expect((await fetch(base + link.replace(/s=[^&]+/, "s=AAAA"))).status).toBe(403);
    expect((await fetch(base + link.replace("licence_", "licenceX_"))).status).toBe(403);
    expect((await fetch(`${base}/api/files/${key}`)).status).toBe(403);
    // private files are never served by path, on the new or the old path
    expect((await fetch(`${base}/files/${key}`)).status).toBe(404);
    expect((await fetch(`${base}/manus-storage/${key}`)).status).toBe(404);

    const pub = await storagePutPublic("logos/a.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]), "image/png");
    expect(pub.url).toBe(`/files/${pub.key}`);
    expect((await fetch(base + pub.url)).status).toBe(200);
    // links stored before the rename keep working
    expect((await fetch(`${base}/manus-storage/${pub.key}`)).status).toBe(200);
  });

  it("never runs an uploaded page and never leaves the storage folder", async () => {
    const { storagePutPrivate, storageGetSignedUrl } = await import("./storage");
    const { key } = await storagePutPrivate("x/page.html", "<script>alert(1)</script>", "text/html");
    const r = await fetch(base + (await storageGetSignedUrl(key, 60)));
    expect(r.headers.get("content-disposition")).toBe("attachment");
    expect(r.headers.get("content-security-policy")).toContain("sandbox");
    const { localPathFor } = await import("./storageLocal");
    expect(localPathFor("../etc/passwd")).toBeNull();
    expect(localPathFor("public/../../x")).toBeNull();
    expect((await fetch(`${base}/files/public/..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);
  });
});
