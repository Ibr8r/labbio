import "dotenv/config";
import express from "express";
import compression from "compression";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { registerAppRoutes } from "../http/app";
import { registerDevRoutes } from "../http/dev";
import { registerStorageProxy } from "./storageProxy";
import { startWorkers } from "../services/workers";
import { recordError, routeError, trpcError } from "../services/monitoring";

async function startServer() {
  const app = express();
  const server = createServer(app);
  // gzip text responses (HTML, JS, CSS, JSON); uploads and images are left as they are
  app.use(compression());
  // Configure body parser with larger size limit for file uploads
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/platform/config.js", (_req, res) => {
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript());
  });
  registerOAuthRoutes(app);
  registerAppRoutes(app);
  registerStorageProxy(app);
  registerDevRoutes(app);
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
      onError: trpcError,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  // an unexpected error in any route: stored for staff, generic answer for the user
  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error("[route] failed", err instanceof Error ? err.message : err);
    void routeError(req, err, "route");
    if (res.headersSent) return next(err);
    res.status(500).json({ error: "Something went wrong" });
  });
  process.on("unhandledRejection", (reason) => {
    console.error("[process] unhandled rejection", reason);
    const e = reason instanceof Error ? reason : new Error(String(reason));
    void recordError({ source: "server", kind: "process", message: e.message, stack: e.stack });
  });

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => { console.log(`Server listening on port ${port}`); startWorkers(); });
}

startServer().catch(error => { console.error(error); process.exit(1); });
