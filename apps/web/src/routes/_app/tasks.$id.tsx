import { createFileRoute } from "@tanstack/react-router";
import { TaskDetail } from "@/components/TaskDetail";

export const Route = createFileRoute("/_app/tasks/$id")({
  component: function TaskRoute() {
    return <TaskDetail id={Route.useParams().id} />;
  },
});
