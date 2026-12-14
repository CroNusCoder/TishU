import { createFileRoute, redirect } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { AppShell } from "@/components/AppShell";
import { meQuery } from "@/lib/me";

// Quick Send needs no sign-in, on purpose: it's for public PCs.
const PUBLIC_PATHS = ["/send"];

// Its own chunk, so the public page carries none of the app's screens (step 1.18).
const Landing = lazy(() => import("@/components/Landing").then((m) => ({ default: m.Landing })));

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    // Quick Send links are `/#CODE`, the same as the live site, and must work signed out.
    if (location.pathname === "/" && /^[A-Za-z0-9]{6}$/.test(location.hash)) {
      throw redirect({ to: "/send", hash: location.hash.toUpperCase(), replace: true });
    }
    if (PUBLIC_PATHS.includes(location.pathname)) return { landing: false };
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) {
      // Signed-out visitors to `/` see the public page; signed-in people get their home (step 1.18).
      if (location.pathname === "/") return { landing: true };
      // Back to where they were going once they've signed in. The Worker only accepts a same-site path.
      throw redirect({ to: "/signin", search: { returnTo: location.href }, replace: true });
    }
    return { landing: false };
  },
  component: AppOrLanding,
});

function AppOrLanding() {
  const { landing } = Route.useRouteContext();
  if (!landing) return <AppShell />;
  return (
    <Suspense fallback={null}>
      <Landing />
    </Suspense>
  );
}
