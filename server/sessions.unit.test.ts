import { describe, expect, it } from "vitest";
import { parseUserAgent } from "@shared/userAgent";
import { COOKIE_NAME } from "@shared/const";
import { maskIp, requestToken } from "./services/auth/sessions";

describe("signed-in devices", () => {
  it("names devices from their user agent", () => {
    expect(parseUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1")).toEqual({ kind: "phone", os: "iOS", browser: "Safari" });
    expect(parseUserAgent("Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0 Mobile Safari/537.36")).toEqual({ kind: "phone", os: "Android", browser: "Samsung Internet" });
    expect(parseUserAgent("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36")).toEqual({ kind: "tablet", os: "Android", browser: "Chrome" });
    expect(parseUserAgent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 Edg/126.0")).toEqual({ kind: "desktop", os: "Windows", browser: "Edge" });
    expect(parseUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5; rv:127.0) Gecko/20100101 Firefox/127.0")).toEqual({ kind: "desktop", os: "macOS", browser: "Firefox" });
    expect(parseUserAgent(null)).toEqual({ kind: "desktop", os: null, browser: null });
  });

  it("keeps only part of the address", () => {
    expect(maskIp("94.200.12.7")).toBe("94.200.x.x");
    expect(maskIp("::ffff:10.1.2.3")).toBe("10.1.x.x");
    expect(maskIp("2001:db8:1:2::5")).toBe("2001:db8:1::/48");
    expect(maskIp(null)).toBeNull();
  });

  it("reads the session from the cookie, else the preview's header", () => {
    expect(requestToken({ headers: { cookie: `a=1; ${COOKIE_NAME}=tok%2B1; b=2` } })).toEqual({ token: "tok+1", fromCookie: true });
    expect(requestToken({ headers: { authorization: "Bearer xyz" } })).toEqual({ token: "xyz", fromCookie: false });
    expect(requestToken({ headers: {} })).toBeNull();
  });
});
