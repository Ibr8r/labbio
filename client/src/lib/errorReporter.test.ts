import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadOnceForNewVersion } from "./errorReporter";

// B3: a tab left open across a deploy asks for a page part that no longer exists; it should reload once
describe("reload after a new version", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  function stub() {
    const store = new Map<string, string>();
    const reload = vi.fn();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
    vi.stubGlobal("window", { location: { reload } });
    return reload;
  }

  it("reloads once for a missing page part, not again within a minute", () => {
    vi.useFakeTimers();
    const reload = stub();
    const err = new TypeError("Failed to fetch dynamically imported module: https://x/assets/SupplierDashboard-abc.js");
    expect(reloadOnceForNewVersion(err)).toBe(true);
    expect(reloadOnceForNewVersion(err)).toBe(false); // still missing after the reload: show the error page
    vi.advanceTimersByTime(61_000);
    expect(reloadOnceForNewVersion(err)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("does not reload for other errors", () => {
    const reload = stub();
    expect(reloadOnceForNewVersion(new Error("Cannot read properties of undefined"))).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
