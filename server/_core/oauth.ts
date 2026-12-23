import { COOKIE_NAME, ONE_YEAR_MS, OAUTH_STATE_COOKIE, decodeOAuthState } from "@shared/const";
import { ENV } from "./env";
import { parse as parseCookieHeader } from "cookie";
import type { Express, Request, Response } from "express";
import { getSessionCookieOptions } from "./cookies";
import { classifyAuthError, sdk } from "./sdk";
import * as db from "../db";

function getQueryParam(req: Request, key: string): string | undefined {
  const value = req.query[key];
  return typeof value === "string" ? value : undefined;
}

export function registerOAuthRoutes(app: Express) {
  app.get("/api/oauth/callback", async (req: Request, res: Response) => {
    // switched off (or never configured): this sign-in no longer exists here; accounts use email codes
    if (!ENV.manusLoginEnabled) {
      res.redirect(302, "/login");
      return;
    }
    const code = getQueryParam(req, "code");
    const state = getQueryParam(req, "state");

    if (!code || !state) {
      res.status(400).json({ error: "code and state are required" });
      return;
    }

    // CSRF guard: the nonce in `state` must match the one-time cookie that
    // startLogin set in the browser that began this login. An attacker can
    // forge `state`, but cannot plant this cookie in the victim's browser.
    const { nonce, next } = decodeOAuthState(state);
    const expectedNonce = parseCookieHeader(req.headers.cookie ?? "")[OAUTH_STATE_COOKIE];
    if (!nonce || nonce !== expectedNonce) {
      res.status(403).json({ error: "invalid oauth state" });
      return;
    }
    res.clearCookie(OAUTH_STATE_COOKIE, { path: "/", secure: true, sameSite: "none" });

    try {
      const tokenResponse = await sdk.exchangeCodeForToken(code, state);
      const userInfo = await sdk.getUserInfo(tokenResponse.accessToken);

      if (!userInfo.openId) {
        res.status(400).json({ error: "openId missing from user info" });
        return;
      }

      await sdk.syncOAuthUser(userInfo);

      const user = await db.getUserByOpenId(userInfo.openId);
      // a device row for this sign-in; if it cannot be written the sign-in still works, as a cookie without a device
      const started = user ? await import("../services/auth/sessions").then((m) => m.startSession({ req, res, user, method: "oauth" })).then(() => true, () => false) : false;
      if (!started) {
        const sessionToken = await sdk.createSessionToken(userInfo.openId, { name: userInfo.name || "", expiresInMs: ONE_YEAR_MS });
        res.cookie(COOKIE_NAME, sessionToken, { ...getSessionCookieOptions(req), maxAge: ONE_YEAR_MS });
      }

      const fallback = typeof next === "undefined" ? "/" : "/app";
      const destination = typeof next === "string" && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") && !/[\u0000-\u0020]/.test(next) && next.length <= 512 ? next : fallback;
      res.redirect(302, destination);
    } catch (error) {
      console.error(`[OAuth] Callback failed (${classifyAuthError(error)})`);
      res.status(500).json({ error: "OAuth callback failed" });
    }
  });
}
