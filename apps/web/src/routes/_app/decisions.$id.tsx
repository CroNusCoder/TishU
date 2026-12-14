import { createFileRoute } from "@tanstack/react-router";
import { DecisionScreen } from "@/components/Decisions";

export const Route = createFileRoute("/_app/decisions/$id")({
  component: function DecisionRoute() {
    return <DecisionScreen id={Route.useParams().id} />;
  },
});
