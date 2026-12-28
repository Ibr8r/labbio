/**
 * Sends errors that happen in the browser (page crashes, script errors, failed promises, a page part that
 * could not load) to the server's error log (monitor.report), so staff learn about them without screenshots.
 * Plain fetch, so it still works after the React tree has crashed. Each distinct error is sent once per
 * page load, at most 15 per page load, and never blocks or throws.
 */
type Kind = "render" | "script" | "promise" | "chunk";

const sent = new Set<string>();
let count = 0;
const MAX_PER_PAGE = 15;

function isChunkError(message: string): boolean {
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(message);
}

const RELOAD_KEY = "labbio-new-version-reload";

/**
 * A page part that no longer exists on the server (a new version was deployed while this tab was open):
 * reload once so the tab picks up the new version, instead of showing the error page. At most once a minute,
 * so a part that is really missing still ends on the error page rather than reloading in a loop.
 * Returns true when a reload was started.
 */
export function reloadOnceForNewVersion(error: unknown): boolean {
  try {
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (!isChunkError(message)) return false;
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

export function reportError(kind: Kind, error: unknown, extraStack?: string): void {
  try {
    const err = error instanceof Error ? error : new Error(typeof error === "string" ? error : JSON.stringify(error ?? "unknown"));
    const message = String(err.message || err.name || "unknown").slice(0, 2000);
    const finalKind: Kind = isChunkError(message) ? "chunk" : kind;
    const key = `${finalKind}|${message}`;
    if (sent.has(key) || count >= MAX_PER_PAGE) return;
    sent.add(key);
    count++;
    const stack = [err.stack, extraStack].filter(Boolean).join("\n--- component stack ---\n").slice(0, 10_000) || undefined;
    const body = JSON.stringify({ json: { kind: finalKind, message, stack, path: location.pathname.slice(0, 500) } });
    void fetch("/api/trpc/monitor.report", { method: "POST", headers: { "content-type": "application/json" }, body, credentials: "include", keepalive: true }).catch(() => undefined);
  } catch {
    /* reporting must never break the page */
  }
}

let installed = false;
/** Listens for script errors and unhandled promise failures on the whole page. */
export function installErrorReporter(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("error", (ev) => {
    // a resource (image, script tag) that failed to load has no error object; only script errors are reported
    if (!(ev instanceof ErrorEvent)) return;
    reportError("script", ev.error ?? ev.message);
  });
  window.addEventListener("unhandledrejection", (ev) => {
    const r = ev.reason;
    // failed API calls are handled where they are made (and stored on the server when unexpected)
    if (r && typeof r === "object" && (r as { name?: string }).name === "TRPCClientError") return;
    reportError("promise", r);
  });
  // a lazily loaded page part failed (usually after a new version was deployed)
  window.addEventListener("vite:preloadError", (ev) => {
    const payload = (ev as Event & { payload?: unknown }).payload ?? "preload failed";
    reportError("chunk", payload);
    if (reloadOnceForNewVersion(payload)) ev.preventDefault();
  });
}
