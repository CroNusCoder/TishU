import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { TaskForm } from "@/components/TaskForm";
import { capturesQuery } from "@/lib/captures";
import { canCreateAnyTask, meQuery } from "@/lib/me";

export const Route = createFileRoute("/_app/tasks/new")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me && !canCreateAnyTask(me)) throw redirect({ to: "/tasks", replace: true });
  },
  validateSearch: z.object({
    prompt: z.string().optional(),
    project: z.string().optional(),
    /** Step 3.09: a draft from Captured, made into this task. */
    capture: z.string().optional(),
    /** Step 4.02: a sentence for the AI to fill the form from, as from "Make it a task". */
    sentence: z.string().max(500).optional(),
  }),
  loaderDeps: ({ search }) => ({ capture: search.capture }),
  // The draft is read before the form shows, so its title and notes are there to start from.
  loader: async ({ context, deps }) => {
    if (!deps.capture) return { capture: null };
    const { captures } = await context.queryClient.fetchQuery(capturesQuery);
    return { capture: captures.find((c) => c.id === deps.capture) ?? null };
  },
  component: function NewTaskRoute() {
    const { prompt, project, sentence } = Route.useSearch();
    const { capture } = Route.useLoaderData();
    return (
      <TaskForm
        key={capture?.id ?? "new"}
        promptId={prompt}
        initialProjectId={project}
        capture={capture ?? undefined}
        sentence={sentence}
      />
    );
  },
});
