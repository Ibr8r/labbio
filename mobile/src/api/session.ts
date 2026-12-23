import { Platform } from "react-native";
import Constants from "expo-constants";
import { API_URL } from "./config";

/** What every request carries. Held in memory; the token's only stored copy is in the keychain. */
let token: string | null = null;
let account: string | undefined;
let onExpired: () => void = () => undefined;

export const session = {
  setToken: (v: string | null) => void (token = v),
  hasToken: () => token !== null,
  setAccount: (v: string | undefined) => void (account = v),
  setOnExpired: (fn: () => void) => void (onExpired = fn),
  expired: () => { if (token) onExpired(); },
};

const version = Constants.expoConfig?.version ?? "0";
// names the device in «Signed-in devices»
const userAgent = Platform.OS === "ios" ? `labbio/${version} (${(Platform as { isPad?: boolean }).isPad ? "iPad" : "iPhone"}; iOS ${Platform.Version})` : `labbio/${version} (Android ${Platform.Version}; Mobile)`;

export function requestHeaders(): Record<string, string> {
  return {
    ...(Platform.OS === "web" ? {} : { "User-Agent": userAgent }),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(account ? { "x-labbio-account": account } : {}),
  };
}

/** The short-lived address of a private file. It is fetched without the session token, which stays between the app and our server. */
export async function fileLink(id: string): Promise<string> {
  const r = await fetch(`${API_URL}/api/files/${encodeURIComponent(id)}?link=1`, { headers: requestHeaders(), credentials: "omit" });
  const b = (await r.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!r.ok || !b.url) throw new Error(b.error ?? `Download failed (${r.status})`);
  return b.url.startsWith("/") ? `${API_URL}${b.url}` : b.url;
}
