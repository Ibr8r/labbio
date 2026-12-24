import type { Express } from "express";

/**
 * The address the old external sign-in returned to. That sign-in is gone (accounts use email / phone codes),
 * so a bookmark or stale link here simply lands on the sign-in page.
 */
export function registerLegacyLoginRedirect(app: Express) {
  app.get("/api/oauth/callback", (_req, res) => res.redirect(302, "/login"));
}
