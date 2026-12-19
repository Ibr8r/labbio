// In-memory stand-in for the Manus storage API (presign PUT/GET), used only to run the
// integration suite in CI or locally without platform credentials. Never use it in production.
//   node scripts/test-storage-stub.mjs            # listens on 127.0.0.1:4599 (STORAGE_STUB_PORT to change)
//   MANUS_API_URL=http://127.0.0.1:4599 MANUS_API_KEY=local-test pnpm test:integration
import http from "node:http";

const port = Number(process.env.STORAGE_STUB_PORT || 4599);
const base = `http://127.0.0.1:${port}`;
const objects = new Map();

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname === "/health") return res.end("ok");
    if (url.pathname.startsWith("/v1/storage/presign/")) {
      const path = url.searchParams.get("path") ?? "";
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ url: `${base}/obj?path=${encodeURIComponent(path)}` }));
    }
    if (url.pathname === "/obj" && req.method === "PUT") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        objects.set(url.searchParams.get("path"), Buffer.concat(chunks));
        res.end("ok");
      });
      return;
    }
    if (url.pathname === "/obj") {
      const body = objects.get(url.searchParams.get("path"));
      res.statusCode = body ? 200 : 404;
      return res.end(body ?? "");
    }
    res.statusCode = 404;
    res.end();
  })
  .listen(port, "127.0.0.1", () => console.log(`[storage-stub] listening on ${base}`));
