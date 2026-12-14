import { isManager } from "@tishu/shared";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { HandoverWizard } from "@/components/Handover";
import { meQuery } from "@/lib/me";

export const Route = createFileRoute("/_app/admin_/handover/$id")({
  validateSearch: z.object({ action: z.enum(["end", "revoke"]).catch("end") }),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me || !isManager(me.member.role)) throw redirect({ to: "/", replace: true });
  },
  component: function HandoverWizardRoute() {
    return <HandoverWizard memberId={Route.useParams().id} action={Route.useSearch().action} />;
  },
});
