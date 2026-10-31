import { createFileRoute, redirect } from "@tanstack/react-router";
import { Projects } from "@/components/Projects";
import { meQuery } from "@/lib/me";

export const Route = createFileRoute("/_app/admin_/projects")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me?.member.role !== "admin") throw redirect({ to: "/", replace: true });
  },
  component: Projects,
});
