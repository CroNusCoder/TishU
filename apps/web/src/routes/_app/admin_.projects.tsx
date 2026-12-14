import { createFileRoute, redirect } from "@tanstack/react-router";
import { Projects } from "@/components/Projects";
import { managesSomeProject, meQuery } from "@/lib/me";

// Owners and admins see every project here; a lead sees the tree and can change only their own branches.
export const Route = createFileRoute("/_app/admin_/projects")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!managesSomeProject(me)) throw redirect({ to: "/", replace: true });
  },
  component: Projects,
});
