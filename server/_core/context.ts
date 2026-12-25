import type { CreateExpressContextOptions } from "@trpc/server/adapters/express";
import { sdk, type AuthenticatedUser } from "./sdk";

export type TrpcContext = {
  req: CreateExpressContextOptions["req"];
  res: CreateExpressContextOptions["res"];
  user: AuthenticatedUser | null;
  /** Read-only «view as»: the staff member who is looking at this user's account (mutations are refused). */
  viewAsBy?: number;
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
  if (user) {
    // signed-in devices: a device signed out from another device is signed out here
    const sessions = await import("../services/auth/sessions");
    const check = await sessions.sessionAllowed(opts.req, user).catch(() => ({ ok: true, sid: null, legacy: false }));
    if (!check.ok) user = null;
    else if (check.legacy && user.id > 0) await sessions.adoptLegacySession(opts.req, opts.res, user).catch(() => undefined);
  }

  // read-only «view as» (admin tools): a platform admin or super admin sees the platform as one user sees it.
  // Only for staff on a confirmed device, never another staff account; every write is refused (trpc.ts).
  const viewAs = Number(opts.req.headers?.["x-labbio-view-as"] ?? 0);
  if (user && viewAs > 0 && viewAs !== user.id) {
    try {
      const { canViewAs } = await import("../services/adminTools");
      const { assertStaffSecondStep } = await import("../services/auth/totp");
      if (await canViewAs(user.id, viewAs)) {
        await assertStaffSecondStep({ user, req: opts.req } as never);
        const { getDb } = await import("../db");
        const { users } = await import("../../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const target = (await (await getDb())!.select().from(users).where(eq(users.id, viewAs)).limit(1))[0];
        if (target) return { req: opts.req, res: opts.res, user: target as AuthenticatedUser, viewAsBy: user.id };
      }
    } catch {
      // not allowed: carry on as the staff member themselves
    }
  }

  return {
    req: opts.req,
    res: opts.res,
    user,
  };
}
