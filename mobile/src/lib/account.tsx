import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { session } from "@/api/session";
import { queryClient, trpc, type Outputs } from "@/api/trpc";
import { prefs } from "@/native/storage";
import { accountHeaderFor, accountsOf, pickAccount, type Account } from "./accounts";

type Value = { me: Outputs["me"]["bootstrap"]; accounts: Account[]; account: Account; switchTo: (a: Account) => void };
const Ctx = createContext<Value | null>(null);

/** Loads the person once, then keeps the chosen account for every screen and request. */
export function AccountProvider({ loading, failed, children }: { loading: ReactNode; failed: (e: unknown, retry: () => void) => ReactNode; children: ReactNode }) {
  const me = trpc.me.bootstrap.useQuery();
  const switchM = trpc.me.switchWorkspace.useMutation();
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  useEffect(() => { void prefs.get("account").then((v) => setChosen(v || null)); }, []);

  const data = me.data;
  const accounts = useMemo(() => (data ? accountsOf(data) : []), [data]);
  const account = accounts.length && chosen !== undefined ? pickAccount(accounts, chosen, data?.settings.activeWorkspace) : null;
  // set while rendering, before the screens below start their queries
  session.setAccount(accountHeaderFor(account));

  const { mutate } = switchM;
  const switchTo = useCallback((a: Account) => {
    session.setAccount(accountHeaderFor(a));
    // nothing from the other account stays on screen
    queryClient.removeQueries({ predicate: (q) => !(Array.isArray(q.queryKey[0]) && (q.queryKey[0] as string[]).join(".") === "me.bootstrap") });
    setChosen(a.key);
    void prefs.set("account", a.key);
    mutate({ workspace: a.kind });
  }, [mutate]);

  const value = useMemo(() => (data && account ? { me: data, accounts, account, switchTo } : null), [data, account, accounts, switchTo]);
  if (value) return <Ctx value={value}>{children}</Ctx>;
  return me.isError ? failed(me.error, () => void me.refetch()) : loading;
}

export function useAccount() {
  const v = use(Ctx);
  if (!v) throw new Error("useAccount outside AccountProvider");
  return v;
}
