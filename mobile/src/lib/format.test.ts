import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDate, formatSize, groupDigits } from "./format.ts";

test("dates are in UAE time", () => {
  assert.equal(formatDate(new Date("2026-12-31T21:05:00Z"), "en"), "1 Jan 2027, 01:05");
  assert.equal(formatDate(new Date("2026-05-01T08:00:00Z"), "ar"), "1 مايو 2026، 12:00");
});
test("money keeps every digit", () => {
  assert.equal(groupDigits("12345678901234567.89"), "12,345,678,901,234,567.89");
  assert.equal(groupDigits("1500.00"), "1,500");
});
test("file sizes", () => {
  assert.equal(formatSize(200), "1 KB");
  assert.equal(formatSize(2.5 * 1024 * 1024), "2.5 MB");
});
