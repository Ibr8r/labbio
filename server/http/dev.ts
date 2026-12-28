import type { Express } from "express";
import { asc, eq } from "drizzle-orm";
import * as s from "../../drizzle/schema";
import { sdk } from "../_core/sdk";
import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import { getSessionCookieOptions } from "../_core/cookies";
import { db } from "../services/core";

/**
 * Development-only demo sign-in (seed users created by `pnpm seed:demo`).
 * Disabled in production builds (NODE_ENV=production or APP_ENV=production).
 */
export function registerDevRoutes(app: Express) {
  const isProd = () => process.env.NODE_ENV === "production" || process.env.APP_ENV === "production";
  const enabled = () => !isProd() && process.env.LABBIO_ENABLE_DEMO_LOGIN === "true";
  // Demo mailbox: messages the demo would have emailed (sign-in codes), kept on the server instead of being sent
  app.get("/api/dev/mailbox", async (_req, res) => {
    const { demoMailbox, demoMailboxOn } = await import("../services/email/send");
    if (!enabled() || !demoMailboxOn()) return res.status(404).json({ error: "Not found" });
    res.set("Cache-Control", "no-store");
    res.json({ messages: demoMailbox().slice(0, 30) });
  });
  app.get("/api/dev/demo-users", async (_req, res) => {
    if (!enabled()) return res.status(404).json({ error: "Not found" });
    // a stable order (admin, then the buyers, then the rest) so every seeded buyer is on the list
    const rows = await db().select({ email: s.users.email, name: s.users.name }).from(s.users).where(eq(s.users.loginMethod, "demo")).orderBy(asc(s.users.email)).limit(60);
    res.json({ users: rows });
  });
  app.post("/api/dev/login", async (req, res) => {
    if (!enabled()) return res.status(404).json({ error: "Not found" });
    const email = String(req.body?.email ?? "").trim().toLowerCase();
    if (!email) return res.status(400).json({ error: "email required" });
    const u = (await db().select().from(s.users).where(eq(s.users.openId, `demo:${email}`)).limit(1))[0];
    if (!u || u.loginMethod !== "demo") return res.status(404).json({ error: "Demo user not found" });
    const session = await (await import("../services/auth/sessions")).openSession({ req, res, user: u, method: "demo", client: req.body?.client === "mobile" ? "mobile" : "web" });
    res.json({ ok: true, user: { id: u.id, name: u.name, email: u.email }, sessionToken: session.token });
  });
}
