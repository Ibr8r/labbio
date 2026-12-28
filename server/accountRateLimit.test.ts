import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { ACCOUNT_RATE_MESSAGE, countCall, resetAccountRateLimit } from "./_core/accountRateLimit";
import { serverErrorAr } from "@shared/serverErrors";

const saved = { ...process.env };
beforeEach(() => { process.env.LABBIO_RATE_LIMIT_IN_TESTS = "1"; resetAccountRateLimit(); });
afterEach(() => { process.env = { ...saved }; resetAccountRateLimit(); });

const over = (fn: () => void) => {
  try { fn(); } catch (e) { return e; }
  return null;
};

describe("general per-account limit per minute (phase 4)", () => {
  it("allows an account 60 changes a minute and refuses the 61st with TOO_MANY_REQUESTS", () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 60; i++) countCall({ userId: 7 }, "mutation", t0 + i);
    const e = over(() => countCall({ userId: 7 }, "mutation", t0 + 61)) as TRPCError;
    expect(e).toBeInstanceOf(TRPCError);
    expect(e.code).toBe("TOO_MANY_REQUESTS");
    expect(e.message).toBe(ACCOUNT_RATE_MESSAGE);
  });

  it("counts each account apart, and reads apart from changes", () => {
    const t0 = 2_000_000;
    for (let i = 0; i < 60; i++) countCall({ userId: 1 }, "mutation", t0);
    expect(over(() => countCall({ userId: 2 }, "mutation", t0))).toBeNull();
    expect(over(() => countCall({ userId: 1 }, "query", t0))).toBeNull();
  });

  it("starts again after the minute", () => {
    const t0 = 3_000_000;
    for (let i = 0; i < 60; i++) countCall({ userId: 3 }, "mutation", t0);
    expect(over(() => countCall({ userId: 3 }, "mutation", t0 + 1))).not.toBeNull();
    expect(over(() => countCall({ userId: 3 }, "mutation", t0 + 60_000))).toBeNull();
  });

  it("limits visitors by address: 20 changes and 300 reads a minute", () => {
    const t0 = 4_000_000;
    for (let i = 0; i < 20; i++) countCall({ ip: "203.0.113.5" }, "mutation", t0);
    expect(over(() => countCall({ ip: "203.0.113.5" }, "mutation", t0))).not.toBeNull();
    expect(over(() => countCall({ ip: "203.0.113.6" }, "mutation", t0))).toBeNull();
    for (let i = 0; i < 300; i++) countCall({ ip: "198.51.100.1" }, "query", t0);
    expect(over(() => countCall({ ip: "198.51.100.1" }, "query", t0))).not.toBeNull();
  });

  it("an account gets 600 reads a minute (a page load sends many)", () => {
    const t0 = 5_000_000;
    for (let i = 0; i < 600; i++) countCall({ userId: 9 }, "query", t0);
    expect(over(() => countCall({ userId: 9 }, "query", t0))).not.toBeNull();
  });

  it("each limit can be set or turned off by environment", () => {
    process.env.LABBIO_RATE_USER_MUTATION_PER_MIN = "2";
    const t0 = 6_000_000;
    countCall({ userId: 4 }, "mutation", t0); countCall({ userId: 4 }, "mutation", t0);
    expect(over(() => countCall({ userId: 4 }, "mutation", t0))).not.toBeNull();
    process.env.LABBIO_RATE_USER_MUTATION_PER_MIN = "0";
    for (let i = 0; i < 500; i++) countCall({ userId: 5 }, "mutation", t0);
  });

  it("is off in test runs unless asked for", () => {
    delete process.env.LABBIO_RATE_LIMIT_IN_TESTS;
    process.env.APP_ENV = "test";
    for (let i = 0; i < 500; i++) countCall({ userId: 6 }, "mutation", 7_000_000);
  });

  it("has an Arabic message", () => {
    expect(serverErrorAr(ACCOUNT_RATE_MESSAGE)).toMatch(/عمليات كثيرة/);
  });
});
