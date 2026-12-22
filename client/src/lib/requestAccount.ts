import type { QueryClient } from "@tanstack/react-query";

/**
 * The account the open page works in ("provider", "supplier:<orgId>", …), sent with every API call as
 * `x-labbio-account`, so the server uses that account's own competition profile (a merchant never acts with the
 * person's service-provider profile, or the other way round).
 */
let current: string | undefined;

export function requestAccountHeader(): Record<string, string> {
  return current ? { "x-labbio-account": current } : {};
}

/**
 * Called while the app shell renders, before the page's queries start. When the account changes, cached answers
 * that came from the other account are dropped (the sign-in itself and the account list stay).
 */
export function syncRequestAccount(key: string | undefined, qc: QueryClient) {
  if (key === current) return;
  const had = current;
  current = key;
  if (had !== undefined) {
    qc.removeQueries({
      predicate: (q) => {
        const path = Array.isArray(q.queryKey[0]) ? (q.queryKey[0] as string[]).join(".") : String(q.queryKey[0]);
        return path !== "auth.me" && path !== "me.bootstrap";
      },
    });
  }
}
