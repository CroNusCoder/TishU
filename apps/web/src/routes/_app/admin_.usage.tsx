import { can } from "@tishu/shared";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { Usage } from "@/components/Usage";
import { actorOf, meQuery } from "@/lib/me";

// Step 5.04: the plan, each limit, what's used and what the next plan gives. The owner's alone.
export const Route = createFileRoute("/_app/admin_/usage")({
  beforeLoad: async ({ context }) => {
    const actor = actorOf(await context.queryClient.ensureQueryData(meQuery));
    if (!actor || !can(actor, "see_usage")) throw redirect({ to: "/", replace: true });
  },
  // Step 5.05: back from the provider's checkout.
  validateSearch: z.object({ paid: z.literal(1).optional().catch(undefined) }),
  component: UsagePage,
});

function UsagePage() {
  const { paid } = Route.useSearch();
  return <Usage paid={paid === 1} />;
}
