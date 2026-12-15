import { createFileRoute, redirect } from "@tanstack/react-router";
import { Hiring } from "@/components/Hiring";
import { managesTeam, meQuery } from "@/lib/me";

// Step 5.12: openings and applicants, for owners and admins.
export const Route = createFileRoute("/_app/admin_/hiring")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!managesTeam(me)) throw redirect({ to: "/", replace: true });
  },
  component: Hiring,
});
