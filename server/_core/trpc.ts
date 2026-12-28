import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { safeErrorShape } from "./errorShape";
import { bumpDataEpoch } from "./dataEpoch";
import { observing, recordProcedure } from "./testObserver";
import { countCall } from "./accountRateLimit";
import { ENV } from "./env";

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  // no stack traces or internal error text in API responses, in any environment (logged server-side instead)
  errorFormatter: ({ shape, error }) => safeErrorShape(shape, error),
});

export const router = t.router;

/** Maintenance (read-only) mode: refuses changes while it is on (services/readOnly.ts). */
const readOnlyGuard = t.middleware(async ({ ctx, type, path, next }) => {
  // «view as» is read-only: nothing is changed in the viewed account
  if (type === "mutation" && ctx.viewAsBy) throw new TRPCError({ code: "FORBIDDEN", message: "VIEW_AS_READ_ONLY" });
  if (type === "mutation") {
    const { writeAllowed, READ_ONLY_ERROR } = await import("../services/readOnly");
    if (!(await writeAllowed(path))) throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: READ_ONLY_ERROR });
    // WF-N7: any change (done or failed half-way) makes cached heavy reads stale
    try { return await next(); } finally { bumpDataEpoch(); }
  }
  return next();
});
/** MWV: in test runs only, record each call and its outcome for the coverage matrix (testObserver.ts). */
const observe = t.middleware(async ({ ctx, type, path, next }) => {
  if (!observing) return next();
  const r = await next();
  recordProcedure(path, type, r.ok, r.ok ? undefined : (r as { error: TRPCError }).error.code, !!ctx.user, ctx.user?.role === "admin");
  return r;
});
/** Phase 4: the general per-account (visitors: per-address) limit per minute, before any work (accountRateLimit.ts). */
const accountLimit = t.middleware(async ({ ctx, type, next }) => {
  countCall({ userId: ctx.user?.id ?? null, ip: ctx.user ? null : clientAddress(ctx.req) }, type);
  return next();
});
function clientAddress(req: TrpcContext["req"] | undefined): string | null {
  if (!req) return null;
  const hops = ENV.trustedProxyHops;
  const xff = req.headers?.["x-forwarded-for"];
  const list = (Array.isArray(xff) ? xff.join(",") : String(xff ?? "")).split(",").map((v) => v.trim()).filter(Boolean);
  if (hops > 0 && list.length) return list[Math.max(0, list.length - hops)] ?? null;
  return req.ip ?? req.socket?.remoteAddress ?? null;
}
const base = t.procedure.use(observe).use(accountLimit).use(readOnlyGuard);

export const publicProcedure = base;

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = base.use(requireUser);

export const adminProcedure = base.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);
