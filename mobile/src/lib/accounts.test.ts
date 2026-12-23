import assert from "node:assert/strict";
import { test } from "node:test";
import { accountHeaderFor, accountsOf, pickAccount } from "./accounts.ts";

const source = {
  user: { name: "Maryam" },
  provider: { displayName: "Gulf Cool" },
  memberships: [
    { orgId: "C1", type: "buyer_company", role: "owner", name: "Acme", nameAr: "أكمي", nameEn: "Acme" },
    { orgId: "P1", type: "provider_company", role: "owner", name: "Gulf Cool LLC" },
    { orgId: "S1", type: "supplier", role: "finance", name: "Store", nameEn: "Store" },
  ],
};

test("lists the four account types once each; a provider company is not a separate account", () => {
  assert.deepEqual(accountsOf(source).map((a) => a.key), ["buyer", "company:C1", "provider", "supplier:S1"]);
  assert.deepEqual(accountsOf({ ...source, provider: null, memberships: [] }).map((a) => a.key), ["buyer"]);
});

test("falls back to the other language for a company name", () => {
  assert.equal(accountsOf(source)[3].nameAr, "Store");
});

test("never restores an account the person no longer has", () => {
  const all = accountsOf(source);
  assert.equal(pickAccount(all, "supplier:S1").key, "supplier:S1");
  assert.equal(pickAccount(all, "supplier:GONE").key, "buyer");
  assert.equal(pickAccount(all, null, "provider").key, "provider");
});

test("the account header is sent only for provider and supplier accounts", () => {
  assert.deepEqual(accountsOf(source).map(accountHeaderFor), [undefined, undefined, "provider", "supplier:S1"]);
});
