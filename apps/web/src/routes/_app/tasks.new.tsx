import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { TaskForm } from "@/components/TaskForm";
import { canCreateAnyTask, meQuery } from "@/lib/me";

export const Route = createFileRoute("/_app/tasks/new")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me && !canCreateAnyTask(me)) throw redirect({ to: "/tasks", replace: true });
  },
  validateSearch: z.object({ prompt: z.string().optional(), project: z.string().optional() }),
  component: function NewTaskRoute() {
    const { prompt, project } = Route.useSearch();
    return <TaskForm promptId={prompt} initialProjectId={project} />;
  },
});
