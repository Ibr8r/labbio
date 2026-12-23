import { OAUTH_STATE_COOKIE, encodeOAuthState } from "@shared/const";

export { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";

// Start the older external (Manus) sign-in, only where it is still switched on. Call this from an event handler or effect at the
// moment you want to navigate, e.g. `onClick={() => startLogin()}`.
//
// It has SIDE EFFECTS — it mints a one-time nonce, writes the __Host- state
// cookie, and navigates immediately — so the cookie nonce always matches the
// `state` it sends. Do NOT call it during render (no `href={startLogin()}` /
// `loginUrl={...}`): each call overwrites the cookie, so a stray render-phase
// call would desync it from an in-flight login and the callback would reject it
// with "invalid oauth state". It returns void by design, so there is no URL to
// stash across renders.
/** Whether the older external sign-in is set up in this environment (portal URL and project id are present). */
export const manusLoginConfigured = () => Boolean(window.__LABBIO_CONFIG__?.oauthPortalUrl && window.__LABBIO_CONFIG__?.projectId);

/** A same-origin path to continue to after sign-in (query string allowed). */
export function isSafeNext(next: string): boolean {
  return next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") && !/[\u0000-\u0020]/.test(next) && next.length <= 512;
}

export const startLogin = (next = "/app") => {
  const oauthPortalUrl = window.__LABBIO_CONFIG__?.oauthPortalUrl;
  const appId = window.__LABBIO_CONFIG__?.projectId;
  if (!oauthPortalUrl || !appId) throw new Error("This sign-in method is not available");
  const redirectUri = `${window.location.origin}/api/oauth/callback`;

  const nonce = crypto.randomUUID();
  document.cookie = `${OAUTH_STATE_COOKIE}=${nonce}; Path=/; Max-Age=600; SameSite=None; Secure`;
  const safeNext = isSafeNext(next) ? next : "/app";
  const state = encodeOAuthState({ redirectUri, nonce, next: safeNext });

  const url = new URL(`${oauthPortalUrl}/app-auth`);
  url.searchParams.set("appId", appId);
  url.searchParams.set("redirectUri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("responseType", "code");

  window.location.href = url.toString();
};
