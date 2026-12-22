import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import { sdk, type AuthenticatedUser } from "./sdk";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: AuthenticatedUser | null;
};

export async function createContext(
  opts: CreateExpressContextOptions
): Promise<TrpcContext> {
  let user: AuthenticatedUser | null = null;

  try {
    user = await sdk.authenticateRequest(opts.req);
  } catch (error) {
    // Authentication is optional for public procedures.
    user = null;
  }
  if (user && !user.isCron) {
    // signed-in devices: a device signed out from another device is signed out here
    const sessions = await import("../services/auth/sessions");
    const check = await sessions.sessionAllowed(opts.req, user).catch(() => ({ ok: true, sid: null, legacy: false }));
    if (!check.ok) user = null;
    else if (check.legacy && user.id > 0) await sessions.adoptLegacySession(opts.req, opts.res, user).catch(() => undefined);
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
  };
}
