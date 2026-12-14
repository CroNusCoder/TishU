import { createFileRoute } from "@tanstack/react-router";
import { GoalFormScreen } from "@/components/Goals";

export const Route = createFileRoute("/_app/goals/$id_/edit")({
  component: function EditGoalRoute() {
    return <GoalFormScreen id={Route.useParams().id} />;
  },
});
