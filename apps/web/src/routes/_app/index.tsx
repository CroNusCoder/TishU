import { startPageFor } from "@tishu/shared";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { Home } from "@/components/Home";
import { actorOf, meQuery } from "@/lib/me";

type HomeSearch = { from?: "start" };

export const Route = createFileRoute("/_app/")({
  // `?from=start` marks the app opening (after sign-in, or from the installed icon), where owners, admins and leads
  // start on the map instead (step 1.15). Tapping Home later always shows "My day".
  validateSearch: (search: Record<string, unknown>): HomeSearch =>
    search.from === "start" ? { from: "start" } : {},
  beforeLoad: async ({ context, search }) => {
    if (search.from !== "start") return;
    const me = await context.queryClient.ensureQueryData(meQuery);
    const actor = actorOf(me);
    throw redirect({ to: actor ? startPageFor(actor) : "/", replace: true });
  },
  component: Home,
});
