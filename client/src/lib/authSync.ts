/**
 * Signing out in one tab signs out the site's other open tabs in the same browser (B13).
 * BroadcastChannel where the browser has it, a storage event otherwise. Only "signed out" is sent: nothing personal.
 */
const CHANNEL = "labbio-auth";
const KEY = "labbio-signed-out";

export function announceSignOut() {
  try {
    const ch = new BroadcastChannel(CHANNEL);
    ch.postMessage({ type: "signed-out" });
    ch.close();
  } catch {
    /* older browser: the storage event below still reaches the other tabs */
  }
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* storage blocked */
  }
}

/** Runs `onSignedOut` when another tab of this site signs out. Returns a stop function. */
export function onSignOutElsewhere(onSignedOut: () => void): () => void {
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    onSignedOut();
  };
  let ch: BroadcastChannel | null = null;
  try {
    ch = new BroadcastChannel(CHANNEL);
    ch.onmessage = (e) => {
      if (e.data?.type === "signed-out") fire();
    };
  } catch {
    ch = null;
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY && e.newValue) fire();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    ch?.close();
    window.removeEventListener("storage", onStorage);
  };
}
