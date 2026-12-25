/**
 * Urdu and Hindi cover the provider's daily pages: every one-off L(ar, en) text in these files must have both
 * translations in extra.ts, so a new English text there is not silently left untranslated. Pages outside the list
 * fall back to English, which the language picker says.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extraHas, inExtra } from "./extra";

const SRC = path.resolve(__dirname, "..");
export const EXTRA_FILES = [
  ...["_shared", "Dashboard", "Opportunities", "OpportunityDetail", "QuoteEditor", "Quotes", "ExtendValidityCard", "FinalOfferCard", "Auctions"].map((f) => `pages/provider/${f}.tsx`),
  "components/app/ExtraLangPicker.tsx",
  // the transaction hub, shared by every account
  ...["TransactionHub", "TransactionHubViews", "ProjectStage"].map((f) => `pages/shared/${f}.tsx`),
  // the contracts and invoices lists share these pieces
  "components/app/ListBoard.tsx",
];

function englishTexts(file: string): string[] {
  const src = fs.readFileSync(path.join(SRC, file), "utf8");
  const out: string[] = [];
  for (const m of src.matchAll(/\bL\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/g)) if (m[2]) out.push(JSON.parse(`"${m[2]}"`));
  return out;
}

describe("Urdu and Hindi for providers", () => {
  it("every text in the provider's daily pages has Urdu and Hindi", () => {
    const missing = EXTRA_FILES.flatMap((f) => englishTexts(f).filter((en) => !extraHas(en)).map((en) => `${f}: ${en}`));
    expect(missing).toEqual([]);
  });
  it("translations are not left in English or empty", () => {
    expect(inExtra("ur", "My active offers")).toBe("میری فعال پیشکشیں");
    expect(inExtra("hi", "My active offers")).toBe("मेरे सक्रिय ऑफ़र");
    expect(inExtra("ur", "a text that has no translation")).toBe("a text that has no translation");
  });
});
