import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, hotp, matchStep, stepAt } from "./totp";

describe("authenticator codes (RFC 6238)", () => {
  // RFC 6238 appendix B, SHA-1 secret "12345678901234567890"
  const secret = Buffer.from("12345678901234567890");
  it("matches the RFC test vectors", () => {
    expect(hotp(secret, Math.floor(59 / 30))).toBe("287082");
    expect(hotp(secret, Math.floor(1111111109 / 30))).toBe("081804");
    expect(hotp(secret, Math.floor(1234567890 / 30))).toBe("005924");
  });
  it("base32 round-trips", () => {
    expect(base32Decode(base32Encode(secret)).equals(secret)).toBe(true);
    expect(base32Encode(secret)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  });
  it("accepts the current code and one step of drift, refuses others", () => {
    const now = 1_700_000_000_000;
    const st = stepAt(now);
    expect(matchStep(secret, hotp(secret, st), now)).toBe(st);
    expect(matchStep(secret, hotp(secret, st - 1), now)).toBe(st - 1);
    expect(matchStep(secret, hotp(secret, st + 3), now)).toBeNull();
    expect(matchStep(secret, "12ab56", now)).toBeNull();
  });
});
