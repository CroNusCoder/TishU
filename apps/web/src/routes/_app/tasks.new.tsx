import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { TaskForm } from "@/components/TaskForm";

export const Route = createFileRoute("/_app/tasks/new")({
  validateSearch: z.object({ prompt: z.string().optional(), project: z.string().optional() }),
  component: function NewTaskRoute() {
    const { prompt, project } = Route.useSearch();
    return <TaskForm promptId={prompt} initialProjectId={project} />;
  },
});
