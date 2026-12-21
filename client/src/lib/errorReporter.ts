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
  window.addEventListener("vite:preloadError", (ev) => reportError("chunk", (ev as Event & { payload?: unknown }).payload ?? "preload failed"));
}
