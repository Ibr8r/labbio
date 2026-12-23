import { TRPCClientError } from "@trpc/client";
import { serverErrorAr } from "@labbio/server-errors";
import { dict } from "@labbio/dict";
import type { Locale } from "./index";

/** The same wording the site shows for a server error, in the app's language. */
export function errorText(e: unknown, locale: Locale): string {
  const t = (k: string) => dict[locale].get(k) ?? k;
  const msg = e instanceof Error ? e.message.trim() : "";
  if (msg === "SERVER_TOO_OLD") return locale === "ar" ? "هذا الخادم لا يدعم التطبيق بعد. حدّث الخادم ثم أعد المحاولة." : "This server does not support the app yet. Update the server, then try again.";
  const ar = serverErrorAr(msg);
  if (e instanceof TRPCClientError) {
    const code = e.data?.code as string | undefined;
    if (!code) return t("e.server");
    if (code === "UNAUTHORIZED") return t("e.loginRequired");
    if (code === "INTERNAL_SERVER_ERROR") return t("e.server");
    if (code === "TOO_MANY_REQUESTS" && !ar) return t("e.tooMany");
    if (code === "BAD_REQUEST" && msg.startsWith("[")) return t("e.fields");
    if (ar) return locale === "ar" ? ar : msg;
    if (code === "FORBIDDEN") return t("e.forbidden");
    return locale === "ar" ? t("e.generic") : msg || t("e.generic");
  }
  if (/network|fetch|abort|timed? ?out|connect|unable to resolve host/i.test(msg)) return t("e.server");
  if (ar) return locale === "ar" ? ar : msg;
  return locale === "ar" && !/[\u0600-\u06FF]/.test(msg) ? t("e.generic") : msg || t("e.generic");
}
