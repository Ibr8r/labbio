import { QueryCache, QueryClient } from "@tanstack/react-query";
import { httpBatchLink, TRPCClientError } from "@trpc/client";
import { createTRPCReact } from "@trpc/react-query";
import type { inferRouterOutputs } from "@trpc/server";
import superjson from "superjson";
// types only: nothing from the server is bundled
import type { AppRouter } from "@labbio/api";
import { API_URL } from "./config";
import { requestHeaders, session } from "./session";

export const trpc = createTRPCReact<AppRouter>();
export type Outputs = inferRouterOutputs<AppRouter>;

export const errorCode = (e: unknown) => (e instanceof TRPCClientError ? (e.data?.code as string | undefined) : undefined);
const FINAL = new Set(["UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND", "BAD_REQUEST", "PRECONDITION_FAILED"]);

export const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: (e) => { if (errorCode(e) === "UNAUTHORIZED") session.expired(); } }),
  defaultOptions: { queries: { staleTime: 15_000, retry: (n, e) => !FINAL.has(errorCode(e) ?? "") && n < 2 } },
});

const TIMEOUT_MS = 20_000;
export const trpcClient = trpc.createClient({
  links: [
    httpBatchLink({
      url: `${API_URL}/api/trpc`,
      transformer: superjson,
      headers: requestHeaders,
      // the token is the only credential: cookies are never sent or kept
      async fetch(input, init) {
        const timeout = new AbortController();
        const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
        init?.signal?.addEventListener("abort", () => timeout.abort());
        try {
          return await fetch(input as string, { ...(init as RequestInit), credentials: "omit", signal: timeout.signal });
        } finally {
          clearTimeout(timer);
        }
      },
    }),
  ],
});
