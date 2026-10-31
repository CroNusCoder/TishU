import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { taskQuery } from "@/components/TaskDetail";
import { TaskForm } from "@/components/TaskForm";

export const Route = createFileRoute("/_app/tasks/$id_/edit")({
  component: function EditTaskRoute() {
    const task = useQuery(taskQuery(Route.useParams().id));
    if (task.isError) {
      return (
        <p role="alert" className="p-5 text-base text-danger">
          We couldn&apos;t find that task.
        </p>
      );
    }
    // The form starts from these values, so it waits for them.
    return task.data ? <TaskForm task={task.data} /> : null;
  },
});
