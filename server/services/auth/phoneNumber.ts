import { normalizeDigits } from "../../domain/privacy";

/**
 * UAE mobile numbers only (+971 5X XXX XXXX). Sign-in codes are not sent abroad:
 * that keeps costs predictable and closes the international "SMS pumping" fraud
 * route, where bots request codes to premium numbers in other countries.
 */
const UAE_MOBILE = /^\+9715\d{8}$/;

/**
 * Turns what a person types into E.164 (+9715XXXXXXXX), or null if it is not a UAE mobile number.
 * Accepts Arabic and Persian digits, spaces, dashes, dots and brackets, and the forms
 * 05X..., 5X..., 9715X..., +9715X... and 009715X....
 */
export function normalizeUaeMobile(input: string): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  let v = normalizeDigits(input).replace(/[\s\-().\u200e\u200f\u202a-\u202e]/g, "");
  if (v.startsWith("00")) v = `+${v.slice(2)}`;
  if (/^9715\d{8}$/.test(v)) v = `+${v}`;
  else if (/^05\d{8}$/.test(v)) v = `+971${v.slice(1)}`;
  else if (/^5\d{8}$/.test(v)) v = `+971${v}`;
  return UAE_MOBILE.test(v) ? v : null;
}

/** +971 50 123 4567 */
export function formatUaeMobile(e164: string): string {
  const m = /^\+971(\d{2})(\d{3})(\d{4})$/.exec(e164);
  return m ? `+971 ${m[1]} ${m[2]} ${m[3]}` : e164;
}

/** +971 50 *** **67, for screens and logs. */
export function maskPhone(e164: string): string {
  const m = /^\+971(\d{2})\d{5}(\d{2})$/.exec(e164);
  return m ? `+971 ${m[1]} *** **${m[2]}` : "***";
}
