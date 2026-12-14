import { isManager } from "@tishu/shared";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { Projects } from "@/components/Projects";
import { meQuery } from "@/lib/me";

export const Route = createFileRoute("/_app/admin_/projects")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me || !isManager(me.member.role)) throw redirect({ to: "/", replace: true });
  },
  component: Projects,
});
