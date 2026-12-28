import assert from "node:assert/strict";
import { test } from "node:test";
import { isCurrent, offersCount, offerStage, requestIcon } from "./requestLook.ts";
const ar = (a: string) => a;
test("icon from what is asked for, then the kind of request", () => {
  assert.equal(requestIcon({ title: "صيانة مكيف منزلي" }), "air-conditioner");
  assert.equal(requestIcon({ title: "نقل أثاث داخل أبوظبي" }), "truck-outline");
  assert.equal(requestIcon({ title: "Office AC maintenance" }), "air-conditioner");
  assert.equal(requestIcon({ title: "Accounting", requestType: "service" }), "clipboard-text-outline");
  assert.equal(requestIcon({ title: "500 صندوق", requestType: "supply" }), "package-variant-closed");
});
test("Arabic number forms", () => {
  assert.deepEqual([0, 1, 2, 3, 10, 11, 99, 100, 103].map((n) => offersCount(n, ar)), ["لا عروض حتى الآن", "عرض واحد حتى الآن", "عرضان حتى الآن", "3 عروض حتى الآن", "10 عروض حتى الآن", "11 عرضاً حتى الآن", "99 عرضاً حتى الآن", "100 عرض حتى الآن", "103 عروض حتى الآن"]);
});
test("stage words", () => {
  assert.equal(offerStage({ status: "published", quotesCount: 3 }, ar)?.text, "قيد استقبال العروض");
  assert.equal(offerStage({ status: "published", quotesCount: 0 }, ar)?.text, "بانتظار العروض");
  assert.equal(offerStage({ status: "closed", quotesCount: 2 }, ar)?.tone, "warn");
  assert.equal(offerStage({ status: "completed", quotesCount: 2 }, ar), null);
  assert.equal(isCurrent("draft"), false);
});
