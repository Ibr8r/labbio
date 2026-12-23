import * as LocalAuthentication from "expo-local-authentication";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import { session } from "@/api/session";
import { queryClient, trpcClient } from "@/api/trpc";
import { clearDownloads } from "@/native/files";
import { prefs, tokenStore } from "@/native/storage";
import { shouldLock } from "./lock";

export type Status = "loading" | "signedOut" | "locked" | "signedIn";
type Value = {
  status: Status;
  /** true when the session ended by itself (expired, or signed out from another device) */
  ended: boolean;
  biometric: boolean;
  signIn: (token: string) => Promise<void>;
  signOut: () => Promise<void>;
  unlock: (prompt: string) => Promise<boolean>;
  setBiometric: (on: boolean, prompt: string) => Promise<"ok" | "unavailable" | "failed">;
};
const Ctx = createContext<Value | null>(null);

// Face ID / fingerprint, or the phone's passcode when it fails
const ask = async (promptMessage: string) => (await LocalAuthentication.authenticateAsync({ promptMessage })).success;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>("loading");
  const [ended, setEnded] = useState(false);
  const [biometric, setBio] = useState(false);
  const leftAt = useRef<number | null>(null);

  const wipe = useCallback(async () => {
    session.setToken(null);
    session.setAccount(undefined);
    queryClient.clear();
    setStatus("signedOut");
    setBio(false);
    clearDownloads();
    await Promise.all([tokenStore.clear(), prefs.set("account", ""), prefs.set("biometric", "")]);
  }, []);

  useEffect(() => {
    session.setOnExpired(() => { setEnded(true); void wipe(); });
    void (async () => {
      // an unreadable keychain entry (restored phone) means signing in again, never a stuck app
      const [token, bio] = await Promise.all([tokenStore.get().catch(() => null), prefs.get("biometric")]);
      if (!token) return setStatus("signedOut");
      setBio(bio === "1");
      session.setToken(token);
      setStatus(bio === "1" ? "locked" : "signedIn");
    })();
  }, [wipe]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "background") leftAt.current = Date.now();
      else if (s === "active") {
        const away = leftAt.current;
        leftAt.current = null;
        if (shouldLock(biometric, away, Date.now())) setStatus((v) => (v === "signedIn" ? "locked" : v));
      }
    });
    return () => sub.remove();
  }, [biometric]);

  const value = useMemo<Value>(
    () => ({
      status,
      ended,
      biometric,
      signIn: async (token) => {
        await tokenStore.set(token);
        session.setToken(token);
        queryClient.clear();
        setEnded(false);
        setStatus("signedIn");
      },
      signOut: async () => {
        // ends the token on the server; throws when offline so the person knows it is still valid there
        await trpcClient.auth.logout.mutate();
        await wipe();
      },
      unlock: async (prompt) => {
        const ok = await ask(prompt);
        if (ok) setStatus("signedIn");
        return ok;
      },
      setBiometric: async (on, prompt) => {
        if (on && (await LocalAuthentication.getEnrolledLevelAsync()) === LocalAuthentication.SecurityLevel.NONE) return "unavailable";
        if (!(await ask(prompt))) return "failed";
        await prefs.set("biometric", on ? "1" : "");
        setBio(on);
        return "ok";
      },
    }),
    [status, ended, biometric, wipe],
  );
  return <Ctx value={value}>{children}</Ctx>;
}

export function useSession() {
  const v = use(Ctx);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}
