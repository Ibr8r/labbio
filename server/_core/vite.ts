import express, { type Express } from "express";
import fs from "fs";
import { type Server } from "http";
import { nanoid } from "nanoid";
import path from "path";
import { createServer as createViteServer } from "vite";
import viteConfig from "../../vite.config";
import { applyHead, applyJsonLd, applySocial, serviceHead, siteJsonLd } from "../services/servicePages";
import { providerHead } from "../services/providerPages";

/** The public address the page is served at (for canonical links). */
function siteBase(req: express.Request): string {
  const configured = (process.env.APP_BASE_URL ?? "").replace(/\/+$/, "");
  return configured || `${req.protocol}://${req.get("host")}`;
}

/** The HTML shell with this address's own title/description/robots (service pages), never failing the page. */
export async function shellFor(req: express.Request, html: string): Promise<string> {
  let head = null;
  try { const path = new URL(req.originalUrl, "http://local").pathname; head = (await serviceHead(path, siteBase(req))) ?? (await providerHead(path, siteBase(req))); } catch (e) { console.warn("[seo] head failed", (e as Error).message); }
  let out = applyHead(html, head);
  // the home page says who runs the site
  try { if (new URL(req.originalUrl, "http://local").pathname === "/") out = applyJsonLd(out, siteJsonLd(siteBase(req))); } catch { /* never fail the page */ }
  // link previews: the shared image and this page's address, both absolute (query strings are left out)
  try { out = applySocial(out, siteBase(req), new URL(req.originalUrl, "http://local").pathname); } catch { /* never fail the page */ }
  return out;
}

export async function setupVite(app: Express, server: Server) {
  const serverOptions = {
    middlewareMode: true,
    hmr: { server },
    allowedHosts: true as const,
  };

  const vite = await createViteServer({
    ...viteConfig,
    configFile: false,
    // Keep the file-serving limits of vite.config.ts; only the options above differ here.
    server: { ...viteConfig.server, ...serverOptions },
    appType: "custom",
  });

  app.use(vite.middlewares);
  app.use("*", async (req, res, next) => {
    const url = req.originalUrl;

    try {
      const clientTemplate = path.resolve(
        import.meta.dirname,
        "../..",
        "client",
        "index.html"
      );

      // always reload the index.html file from disk incase it changes
      let template = await fs.promises.readFile(clientTemplate, "utf-8");
      template = template.replace(
        `src="/src/main.tsx"`,
        `src="/src/main.tsx?v=${nanoid()}"`
      );
      const page = await shellFor(req, await vite.transformIndexHtml(url, template));
      res.status(200).set({ "Content-Type": "text/html" }).end(page);
    } catch (e) {
      vite.ssrFixStacktrace(e as Error);
      next(e);
    }
  });
}

export function serveStatic(app: Express) {
  const distPath =
    process.env.NODE_ENV === "development"
      ? path.resolve(import.meta.dirname, "../..", "dist", "public")
      : path.resolve(import.meta.dirname, "public");
  if (!fs.existsSync(distPath)) {
    console.error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }

  // hashed build files never change, so browsers may keep them for a year
  app.use("/assets", express.static(path.join(distPath, "assets"), { immutable: true, maxAge: "365d", fallthrough: false }));
  app.use(express.static(distPath, { index: false }));

  // the app's not-found page keeps a real 404 status for crawlers
  let shell: string | null = null;
  const readShell = () => (shell ??= fs.readFileSync(path.resolve(distPath, "index.html"), "utf-8"));
  app.get("/404", (_req, res) => {
    res.status(404).type("html").send(applyHead(readShell(), null));
  });

  // fall through to index.html if the file doesn't exist (with the page's own head tags)
  app.use("*", async (req, res) => {
    res.type("html").send(await shellFor(req, readShell()));
  });
}
