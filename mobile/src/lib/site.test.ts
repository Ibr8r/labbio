import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { bootScript, isSignInPage, nativeRoute, newRequestPath, readSave, safeName, sectionsOf, siteFileId, verdict } from "./site.ts";

const O = "https://labbio.example";
test("only our own site is shown inside the app", () => {
  assert.equal(verdict(`${O}/app/requests/1`, O), "page");
  assert.equal(verdict(O, O), "page");
  assert.equal(verdict(`${O}/api/files/1`, O), "file");
  assert.equal(verdict(`${O}/api/pdf/contract/1?locale=ar`, O), "file");
  assert.equal(verdict("https://labbio.example.evil.com/", O), "outside");
  assert.equal(verdict("https://labbio.example@evil.com/", O), "outside");
  assert.equal(verdict("tel:+971500000000", O), "outside");
  for (const bad of ["javascript:alert(1)", "file:///etc/hosts", "intent://x#Intent;end", "http://labbio.example/"]) assert.equal(verdict(bad, O), "block", bad);
});
test("sign-in page, own screens and account paths", () => {
  assert.equal(siteFileId(`${O}/api/files/01MAXHT9T37YM54Z3TAZXAYNBY?x=1`), "01MAXHT9T37YM54Z3TAZXAYNBY");
  assert.equal(siteFileId(`${O}/api/files/private/att/2026/a.png?e=1&s=2`), null);
  assert.equal(isSignInPage(`${O}/login?next=/app`, O), true);
  assert.equal(isSignInPage(`${O}/login-help`, O), false);
  const id = "01MAXHT9T37YM54Z3TAZXAYNBY";
  assert.equal(nativeRoute(`/provider/messages/${id}`), `/messages/${id}`);
  assert.equal(nativeRoute("/provider/messages"), null);
  assert.equal(newRequestPath({ kind: "company", orgId: "C1" }), "/request?org=C1");
  assert.equal(newRequestPath({ kind: "supplier", orgId: "S1" }), null);
  for (const k of ["buyer", "company", "provider", "supplier"] as const) assert.ok(sectionsOf(k).every((s) => s.path.startsWith("/")));
});
test("the page starts with the app's language, look and company", () => {
  const kept: Record<string, string> = { "labbio-extra-lang": "ur" };
  const attrs: Record<string, string> = {};
  class HTMLAnchorElement { click() { /* page's own */ } }
  vm.runInNewContext(bootScript({ locale: "ar", dark: true, userId: 7, account: { kind: "company", orgId: "C</script>1" } }), {
    HTMLAnchorElement, window: {}, localStorage: { setItem: (k: string, v: string) => { kept[k] = v; }, removeItem: (k: string) => { delete kept[k]; } },
    document: { addEventListener: () => undefined, documentElement: { setAttribute: (k: string, v: string) => { attrs[k] = v; } } },
  });
  assert.deepEqual(kept, { "labbio-locale": "ar", "labbio-theme": "dark", "labbio-tour:7:company": "1", "labbio-active-org:7:company": "C</script>1" });
  assert.equal(attrs["data-in-app"], "1");
});
test("files handed over by a page", () => {
  assert.deepEqual(readSave(JSON.stringify({ type: "save", name: "a.csv", mime: "", data: "QQ==" })), { name: "a.csv", mime: "application/octet-stream", data: "QQ==" });
  assert.equal(readSave("{"), null);
  assert.equal(readSave(JSON.stringify({ type: "other" })), null);
  assert.equal(safeName("../../x/y.pdf"), "_.._x_y.pdf");
});
