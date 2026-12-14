import { createFileRoute } from "@tanstack/react-router";
import { HandoverView } from "@/components/Handover";

export const Route = createFileRoute("/_app/handover/$id")({
  component: function HandoverRoute() {
    return <HandoverView memberId={Route.useParams().id} />;
  },
});
