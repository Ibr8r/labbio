import type { CookieOptions, Request } from "express";

export function getSessionCookieOptions(req: Request): CookieOptions {
  // Preview is public HTTPS in a cross-site frame even when the upstream request is HTTP.
  // The only exception is an explicitly local development host: browsers reject a
  // Secure cookie over http://127.0.0.1, which otherwise makes demo login appear broken.
  const hostname = req.hostname || String(req.headers.host ?? "").split(":")[0];
  const localHttp = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
  return localHttp
    ? { httpOnly: true, path: "/", sameSite: "lax", secure: false }
    : { httpOnly: true, path: "/", sameSite: "none", secure: true };
}
