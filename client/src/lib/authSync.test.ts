import { afterEach, describe, expect, it, vi } from "vitest";
import { announceSignOut, onSignOutElsewhere } from "./authSync";

// B13: signing out in one tab must sign out the other open tabs of the site
describe("sign-out across tabs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("another tab hears the sign-out once (broadcast and storage event together fire it a single time)", async () => {
    const listeners: Array<(e: { key: string; newValue: string }) => void> = [];
    const store = new Map<string, string>();
    vi.stubGlobal("window", { addEventListener: (_: string, f: never) => listeners.push(f), removeEventListener: vi.fn() });
    vi.stubGlobal("localStorage", { setItem: (k: string, v: string) => store.set(k, v) });
    const heard = vi.fn();
    const stop = onSignOutElsewhere(heard);
    announceSignOut(); // the tab that signs out
    await new Promise((r) => setTimeout(r, 20)); // BroadcastChannel delivers asynchronously
    for (const f of listeners) f({ key: "labbio-signed-out", newValue: store.get("labbio-signed-out")! });
    expect(heard).toHaveBeenCalledTimes(1);
    stop();
  });

  it("ignores other storage keys and stops listening when asked", async () => {
    const listeners: Array<(e: { key: string; newValue: string }) => void> = [];
    vi.stubGlobal("window", { addEventListener: (_: string, f: never) => listeners.push(f), removeEventListener: vi.fn() });
    const heard = vi.fn();
    const stop = onSignOutElsewhere(heard);
    for (const f of listeners) f({ key: "labbio-lang", newValue: "en" });
    stop();
    const ch = new BroadcastChannel("labbio-auth");
    ch.postMessage({ type: "signed-out" });
    ch.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(heard).not.toHaveBeenCalled();
  });
});
