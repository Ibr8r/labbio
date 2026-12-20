import { describe, expect, it } from "vitest";
import { fromLegacyNewRequest, newRequestHref } from "./requestLinks";

describe("one way to create a request", () => {
  it("builds smart-request links", () => {
    expect(newRequestHref()).toBe("/request");
    expect(newRequestHref({ cat: "C1" })).toBe("/request?cat=C1");
    expect(newRequestHref({ invite: "favorites" })).toBe("/request?invite=favorites");
  });
  it("forwards the old address with what it carried", () => {
    expect(fromLegacyNewRequest("")).toBe("/request");
    expect(fromLegacyNewRequest("?flow=quick&cat=C1")).toBe("/request?cat=C1");
    expect(fromLegacyNewRequest("?flow=professional&invite=favorites")).toBe("/request?invite=favorites");
    expect(fromLegacyNewRequest("org=01ABCDEFGHJKMNPQRSTVWXYZ12")).toBe("/request?org=01ABCDEFGHJKMNPQRSTVWXYZ12");
  });
});
