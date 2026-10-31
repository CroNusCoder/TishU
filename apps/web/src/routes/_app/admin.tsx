import { createFileRoute, redirect } from "@tanstack/react-router";
import { Members } from "@/components/Members";
import { meQuery } from "@/lib/me";

export const Route = createFileRoute("/_app/admin")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me?.member.role !== "admin") throw redirect({ to: "/", replace: true });
  },
  component: Members,
});
