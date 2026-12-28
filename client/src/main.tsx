import { trpc } from "@/lib/trpc";
import { UNAUTHED_ERR_MSG } from "@shared/const";
import { onSignOutElsewhere } from "@/lib/authSync";
import { reauthLink } from "./lib/reauth";
import { ReauthDialog } from "./components/app/ReauthDialog";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { httpBatchLink, TRPCClientError } from "@trpc/client";
import { getQueryKey } from "@trpc/react-query";
import { createRoot } from "react-dom/client";
import superjson from "superjson";
import App from "./App";
import { viewAsHeader } from "./lib/viewAs";
import { I18nProvider, useI18n } from "./i18n";
import { Toaster } from "./components/ui/sonner";
import "./index.css";
import { installErrorReporter } from "./lib/errorReporter";
import { requestAccountHeader } from "./lib/requestAccount";

installErrorReporter();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: false,
      retry: (count, err) => {
        if (err instanceof TRPCClientError) {
          const code = err.data?.code as string | undefined;
          if (code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "NOT_FOUND" || code === "BAD_REQUEST") return false;
        }
        return count < 2;
      },
    },
  },
});

queryClient.getQueryCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error") {
    const err = event.query.state.error;
    // Expected authorization errors are handled in place (sign-in card / error state); do not redirect or spam the console.
    const code = err instanceof TRPCClientError ? (err.data?.code as string | undefined) : undefined;
    if (code === "UNAUTHORIZED" || (err instanceof Error && err.message === UNAUTHED_ERR_MSG)) {
      queryClient.setQueryData(getQueryKey(trpc.auth.me, undefined, "query"), null);
      return;
    }
    if (code === "FORBIDDEN") return;
    if (import.meta.env.DEV) console.error("[API Query Error]", err);
  }
});

queryClient.getMutationCache().subscribe((event) => {
  if (event.type === "updated" && event.action.type === "error") {
    const err = event.mutation.state.error;
    const code = err instanceof TRPCClientError ? (err.data?.code as string | undefined) : undefined;
    if (code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "PRECONDITION_FAILED" || (err instanceof Error && err.message === UNAUTHED_ERR_MSG)) return;
    if (import.meta.env.DEV) console.error("[API Mutation Error]", err);
  }
});

const trpcClient = trpc.createClient({
  links: [
    reauthLink,
    httpBatchLink({
      url: "/api/trpc",
      transformer: superjson,
      headers() {
        const acc = requestAccountHeader();
        return { ...acc, ...viewAsHeader() };
      },
      fetch(input, init) {
        return globalThis.fetch(input, { ...(init ?? {}), credentials: "include" });
      },
    }),
  ],
});

function Toasts() {
  const { theme } = { theme: document.documentElement.classList.contains("dark") ? "dark" : "light" } as { theme: "light" | "dark" };
  const { dir, locale } = useI18n();
  // under the header: the bottom of the page holds the save and submit buttons, which a message must not cover
  return <Toaster theme={theme} dir={dir} position="top-center" offset={72} mobileOffset={72} richColors closeButton toastOptions={{ duration: 5000, className: locale === "ar" ? "font-arabic" : "" }} />;
}

// older builds copied the signed-in person's details into browser storage: remove that copy
try { localStorage.removeItem("manus-runtime-user-info"); } catch { /* storage unavailable */ }

// another tab signed out: drop this tab's cached data and reload, so it shows the signed-out page (or the public page) at once
onSignOutElsewhere(() => {
  queryClient.clear();
  window.location.reload();
});

createRoot(document.getElementById("root")!).render(
  <I18nProvider>
    <trpc.Provider client={trpcClient} queryClient={queryClient}>
      <QueryClientProvider client={queryClient}>
        <App />
        <Toasts />
        <ReauthDialog />
      </QueryClientProvider>
    </trpc.Provider>
  </I18nProvider>,
);
