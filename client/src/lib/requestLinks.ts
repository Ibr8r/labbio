/**
 * One way to create a request: the smart request at /request. Every "new request" button builds its link here,
 * and the old address /app/requests/new forwards to it with what it carried. The full form stays as the advanced
 * editor of a saved request (/app/requests/:id/edit), reached from the smart request's "professional" step.
 */
export function newRequestHref(opts: { cat?: string | null; org?: string | null; invite?: "favorites" | null; kind?: string | null; emirate?: string | null; forMe?: boolean; text?: string | null; card?: string | null } = {}): string {
  const q = new URLSearchParams();
  if (opts.kind) q.set("kind", opts.kind);
  if (opts.org) q.set("org", opts.org);
  if (opts.cat) q.set("cat", opts.cat);
  if (opts.invite) q.set("invite", opts.invite);
  if (opts.emirate) q.set("emirate", opts.emirate);
  // a personal request, said so where it started (no "who is this for?" question)
  if (opts.forMe && !opts.org) q.set("for", "me");
  // a start card already chosen (the dashboard's «quick start»)
  if (opts.card) q.set("card", opts.card);
  if (opts.text?.trim()) q.set("text", opts.text.trim().slice(0, 2000));
  const s = q.toString();
  return s ? `/request?${s}` : "/request";
}

/** The smart-request link for an old /app/requests/new?… address (cat, org, invite carried over; flow is no longer a choice). */
export function fromLegacyNewRequest(search: string): string {
  const p = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return newRequestHref({ cat: p.get("cat"), org: p.get("org"), invite: p.get("invite") === "favorites" ? "favorites" : null, kind: p.get("kind") });
}

/**
 * A visitor who is not signed in writes the request, then signs in or creates an account before going on.
 * The text (and any files or voice note) stays on the device; after sign-in /request?resume=1 opens the same draft.
 */
export const SIGN_IN_TO_CONTINUE_REQUEST = `/login?next=${encodeURIComponent("/request?resume=1")}&why=request`;
