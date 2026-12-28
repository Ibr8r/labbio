import { useRouter } from "expo-router";
import { useCallback } from "react";
import { nativeRoute } from "./site";

/** Opens an address of the site: the app's own screen when it has one, else the page inside the app. */
export function useOpen() {
  const router = useRouter();
  return useCallback((path: string) => {
    const own = nativeRoute(path);
    router.push((own ?? { pathname: "/site", params: { to: path } }) as never);
  }, [router]);
}
