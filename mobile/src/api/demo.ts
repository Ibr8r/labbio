import { API_URL } from "./config";

/** Demo sign-in: answers only on a development / demo server, and is compiled out of store builds by __DEV__ or the preview variant. */
export const demoAllowed = __DEV__ || process.env.EXPO_PUBLIC_DEMO === "1";
export type DemoUser = { email: string; name: string | null };

export async function demoUsers(): Promise<DemoUser[]> {
  if (!demoAllowed) return [];
  const r = await fetch(`${API_URL}/api/dev/demo-users`, { credentials: "omit" }).catch(() => null);
  if (!r?.ok) return [];
  const b = (await r.json()) as { users?: DemoUser[] };
  // the admin console stays on the site
  return (b.users ?? []).filter((u) => u.email && !u.email.startsWith("admin."));
}

export async function demoSignIn(email: string): Promise<string> {
  const r = await fetch(`${API_URL}/api/dev/login`, { method: "POST", credentials: "omit", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, client: "mobile" }) });
  const b = (await r.json().catch(() => ({}))) as { sessionToken?: string; error?: string };
  if (!r.ok) throw new Error(b.error ?? "Sign-in failed");
  if (!b.sessionToken) throw new Error("SERVER_TOO_OLD");
  return b.sessionToken;
}
