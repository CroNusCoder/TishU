import { can } from "@tishu/shared";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { AiSettings } from "@/components/AiSettings";
import { actorOf, meQuery } from "@/lib/me";

// Step 4.01: this month's AI use, the team's switch and its budget. Owners and admins see it; only the owner changes it.
export const Route = createFileRoute("/_app/admin_/ai")({
  beforeLoad: async ({ context }) => {
    const actor = actorOf(await context.queryClient.ensureQueryData(meQuery));
    if (!actor || !can(actor, "see_ai_usage")) throw redirect({ to: "/", replace: true });
  },
  component: AiSettings,
});
