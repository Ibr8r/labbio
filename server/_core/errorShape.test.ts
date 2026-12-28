import { describe, expect, it } from "vitest";
import express from "express";
import { TRPCError } from "@trpc/server";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { publicProcedure, router } from "./trpc";
import { INTERNAL_ERROR_MESSAGE } from "./errorShape";

// B10: API errors never carry a stack trace or the internal text of an unexpected failure
const testRouter = router({
  boom: publicProcedure.query(() => {
    throw new Error("ER_NO_SUCH_TABLE: Table 'labbio.secret_table' doesn't exist at /app/server/services/x.ts:12");
  }),
  notFound: publicProcedure.query(() => {
    throw new TRPCError({ code: "NOT_FOUND", message: "Request not found" });
  }),
  deliberate: publicProcedure.query(() => {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Database unavailable" });
  }),
});

async function call(path: string) {
  const app = express();
  app.use("/api/trpc", createExpressMiddleware({ router: testRouter, createContext: () => ({ user: null }) as never }));
  const server = app.listen(0);
  try {
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/trpc/${path}`);
    return { status: res.status, text: await res.text() };
  } finally {
    server.close();
  }
}

describe("API error responses", () => {
  for (const env of ["development", "production"]) {
    it(`hide stack and internal text (NODE_ENV=${env})`, async () => {
      const prev = process.env.NODE_ENV;
      process.env.NODE_ENV = env;
      try {
        const r = await call("boom");
        expect(r.status).toBe(500);
        expect(r.text).not.toMatch(/stack|ER_NO_SUCH_TABLE|secret_table|\.ts:\d+/);
        expect(r.text).toContain(INTERNAL_ERROR_MESSAGE);
      } finally {
        process.env.NODE_ENV = prev;
      }
    });
  }
  it("keep the messages the services raise on purpose, without a stack", async () => {
    const a = await call("notFound");
    expect(a.status).toBe(404);
    expect(a.text).toContain("Request not found");
    expect(a.text).not.toContain("stack");
    const b = await call("deliberate");
    expect(b.text).toContain("Database unavailable");
    expect(b.text).not.toContain("stack");
  });
});
