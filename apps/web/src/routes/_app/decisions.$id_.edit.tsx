import { createFileRoute } from "@tanstack/react-router";
import { DecisionFormScreen } from "@/components/Decisions";

export const Route = createFileRoute("/_app/decisions/$id_/edit")({
  component: function EditDecisionRoute() {
    const id = Route.useParams().id;
    return <DecisionFormScreen key={id} id={id} />;
  },
});
