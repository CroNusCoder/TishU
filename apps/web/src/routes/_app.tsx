import { createFileRoute, redirect } from "@tanstack/react-router";
import { AppShell } from "@/components/AppShell";
import { meQuery } from "@/lib/me";

// Quick Send needs no sign-in, on purpose: it's for public PCs.
const PUBLIC_PATHS = ["/send"];

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    // Quick Send links are `/#CODE`, the same as the live site, and must work signed out.
    if (location.pathname === "/" && /^[A-Za-z0-9]{6}$/.test(location.hash)) {
      throw redirect({ to: "/send", hash: location.hash.toUpperCase(), replace: true });
    }
    if (PUBLIC_PATHS.includes(location.pathname)) return;
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me) {
      // Back to where they were going once they've signed in. The Worker only accepts a same-site path.
      const returnTo = location.pathname === "/" ? undefined : location.href;
      throw redirect({ to: "/signin", search: { returnTo }, replace: true });
    }
  },
  component: AppShell,
});
