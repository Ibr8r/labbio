import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";
import { safeErrorShape } from "./errorShape";
import { bumpDataEpoch } from "./dataEpoch";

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
const base = t.procedure.use(readOnlyGuard);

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
