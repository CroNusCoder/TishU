// Kept first so the app's own schemas never see Zod's eval-built parser either.
import "@/lib/zod-config";
import { ApiError } from "@tishu/shared";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "./index.css";
import "@/lib/install";
import { ErrorScreen, NotFound } from "@/components/ErrorScreens";
import { signedOutRedirect } from "@/lib/session";
import { registerServiceWorker } from "@/lib/update";
import { routeTree } from "./routeTree.gen";

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error) => {
      // The session ended, for example when an admin revoked it: to sign-in, and back to this screen after.
      if (error instanceof ApiError && error.status === 401) {
        queryClient.clear();
        const search = signedOutRedirect(router.state.location);
        if (search) void router.navigate({ to: "/signin", search, replace: true });
        else void router.invalidate();
      }
    },
  }),
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
      // The change poll refetches on focus instead, and only what changed (step 1.16, lib/changes.ts).
      refetchOnWindowFocus: false,
    },
  },
});

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultNotFoundComponent: NotFound,
  defaultErrorComponent: ErrorScreen,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

registerServiceWorker();

// After a release, an old tab can ask for a lazy screen that is no longer on the server. Reload into the new version
// once; if that happens again within a minute, the error screen shows instead of a reload loop.
window.addEventListener("vite:preloadError", (event) => {
  const last = Number(sessionStorage.getItem("tishu.preloadReload") ?? 0);
  if (Date.now() - last < 60_000) return;
  event.preventDefault();
  sessionStorage.setItem("tishu.preloadReload", String(Date.now()));
  location.reload();
});

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
