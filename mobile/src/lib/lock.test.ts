import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCK_AFTER_MS, shouldLock } from "./lock.ts";

test("locks after the time limit only", () => {
  assert.equal(shouldLock(true, 1000, 1000 + LOCK_AFTER_MS - 1), false);
  assert.equal(shouldLock(true, 1000, 1000 + LOCK_AFTER_MS), true);
});
test("locks when the clock was moved back, never when off", () => {
  assert.equal(shouldLock(true, 5000, 1000), true);
  assert.equal(shouldLock(false, 0, 1e12), false);
  assert.equal(shouldLock(true, null, 1e12), false);
});
