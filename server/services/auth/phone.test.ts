import { afterEach, describe, expect, it } from "vitest";
import { formatUaeMobile, maskPhone, normalizeUaeMobile } from "./phoneNumber";
import { clientIp, codeHashFor } from "./phoneOtp";
import { missingSmsSettings } from "../sms/send";

describe("normalizeUaeMobile", () => {
  it.each([
    ["0501234567", "+971501234567"],
    ["050 123 4567", "+971501234567"],
    ["50-123-4567", "+971501234567"],
    ["+971 50 123 4567", "+971501234567"],
    ["00971501234567", "+971501234567"],
    ["971551234567", "+971551234567"],
    ["(058) 123.4567", "+971581234567"],
    ["٠٥٠١٢٣٤٥٦٧", "+971501234567"],
    ["۰۵۰۱۲۳۴۵۶۷", "+971501234567"],
    ["\u200e+971 52 123 4567", "+971521234567"],
  ])("accepts %s", (input, out) => expect(normalizeUaeMobile(input)).toBe(out));

  it.each([
    ["041234567", "landline"],
    ["+97141234567", "landline in E.164"],
    ["+966501234567", "Saudi number"],
    ["+447700900123", "UK number"],
    ["05012345", "too short"],
    ["050123456789", "too long"],
    ["05O1234567", "letter O"],
    ["", "empty"],
    ["0".repeat(41), "very long"],
  ])("rejects %s (%s)", (input) => expect(normalizeUaeMobile(input)).toBeNull());

  it("formats and masks", () => {
    expect(formatUaeMobile("+971501234567")).toBe("+971 50 123 4567");
    expect(maskPhone("+971501234567")).toBe("+971 50 *** **67");
    expect(maskPhone("garbage")).toBe("***");
  });
});

describe("codeHashFor", () => {
  const prev = process.env.OTP_SECRET;
  afterEach(() => { process.env.OTP_SECRET = prev; });
  it("binds the code to its challenge and to the secret", () => {
    process.env.OTP_SECRET = "s1";
    const a = codeHashFor("01HZZZZZZZZZZZZZZZZZZZZZZZ", "123456");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toContain("123456");
    expect(codeHashFor("01HZZZZZZZZZZZZZZZZZZZZZZY", "123456")).not.toBe(a);
    process.env.OTP_SECRET = "s2";
    expect(codeHashFor("01HZZZZZZZZZZZZZZZZZZZZZZZ", "123456")).not.toBe(a);
  });
});

describe("clientIp", () => {
  const prev = process.env.TRUSTED_PROXY_HOPS;
  afterEach(() => { process.env.TRUSTED_PROXY_HOPS = prev; });
  const req = (xff: string | undefined, ip = "10.0.0.1") => ({ headers: xff === undefined ? {} : { "x-forwarded-for": xff }, ip, socket: {} }) as never;
  it("takes the address added by the nearest proxy, so a forged left-most entry is ignored", () => {
    delete process.env.TRUSTED_PROXY_HOPS;
    expect(clientIp(req("1.1.1.1, 203.0.113.9"))).toBe("203.0.113.9");
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(clientIp(req("1.1.1.1, 203.0.113.9, 10.1.1.1"))).toBe("203.0.113.9");
  });
  it("falls back to the socket address", () => {
    expect(clientIp(req(undefined))).toBe("10.0.0.1");
    process.env.TRUSTED_PROXY_HOPS = "0";
    expect(clientIp(req("1.1.1.1"))).toBe("10.0.0.1");
  });
});

describe("missingSmsSettings", () => {
  const keys = ["SMS_PROVIDER", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "SMS_FROM", "TWILIO_MESSAGING_SERVICE_SID", "OTP_SECRET", "NODE_ENV", "APP_ENV"] as const;
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  afterEach(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  it("lists what twilio needs", () => {
    for (const k of keys) delete process.env[k];
    process.env.OTP_SECRET = "x";
    expect(missingSmsSettings()).toEqual(["SMS_PROVIDER"]);
    process.env.SMS_PROVIDER = "twilio";
    expect(missingSmsSettings()).toEqual(["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_MESSAGING_SERVICE_SID or SMS_FROM"]);
    Object.assign(process.env, { TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", SMS_FROM: "labbio" });
    expect(missingSmsSettings()).toEqual([]);
  });
  it("refuses the log provider in production", () => {
    for (const k of keys) delete process.env[k];
    Object.assign(process.env, { OTP_SECRET: "x", SMS_PROVIDER: "log" });
    expect(missingSmsSettings()).toEqual([]);
    process.env.NODE_ENV = "production";
    expect(missingSmsSettings()).toHaveLength(1);
  });
});
