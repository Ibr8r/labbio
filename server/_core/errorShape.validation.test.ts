import { describe, expect, it } from "vitest";
import express from "express";
import { z } from "zod";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { publicProcedure, router } from "./trpc";
import { serverErrorAr } from "../../shared/serverErrors";

// U5: a failed input check reads as one sentence naming the field, never raw JSON
const testRouter = router({
  own: publicProcedure.input(z.object({ name: z.string().min(1, "Write a message or attach a file") })).query(({ input }) => input),
  echo: publicProcedure.input(z.object({ title: z.string().min(3), qty: z.number().int() })).query(({ input }) => input),
});

async function call(input: unknown, path = "echo") {
  const app = express();
  app.use("/api/trpc", createExpressMiddleware({ router: testRouter, createContext: () => ({ user: null }) as never }));
  const server = app.listen(0);
  try {
    const port = (server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`);
    const raw = (await res.json()) as { error: { json: { message: string; data: { issues?: Array<{ field: string; message: string }> } } } };
    return { status: res.status, body: { error: raw.error.json } };
  } finally {
    server.close();
  }
}

describe("input validation errors (U5)", () => {
  it("name the field in a sentence and keep the details structured", async () => {
    const r = await call({ title: "a", qty: 1.5 });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/^Check the field "title": /);
    expect(r.body.error.message).not.toContain("[");
    expect(r.body.error.data.issues?.map((i) => i.field)).toEqual(["title", "qty"]);
  });
  it("say a rule's own message as it is", async () => {
    const r = await call({ name: "" }, "own");
    expect(r.body.error.message).toBe("Write a message or attach a file");
  });
  it("read in Arabic on the page", () => {
    expect(serverErrorAr('Check the field "title": Too small: expected string to have >=3 characters')).toMatch(/^راجع الحقل «title»/);
  });
});
