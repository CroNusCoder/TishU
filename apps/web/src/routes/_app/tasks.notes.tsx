import { createFileRoute, redirect } from "@tanstack/react-router";
import { NotesToTasks } from "@/components/NotesToTasks";
import { aiStatusQuery } from "@/lib/ai";
import { canCreateAnyTask, meQuery } from "@/lib/me";

/** Step 4.04: tasks from meeting notes. Only for someone who can make tasks, while AI is on for the team. */
export const Route = createFileRoute("/_app/tasks/notes")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me && !canCreateAnyTask(me)) throw redirect({ to: "/tasks", replace: true });
    const ai = await context.queryClient.ensureQueryData(aiStatusQuery).catch(() => null);
    if (!ai?.available) throw redirect({ to: "/tasks", replace: true });
  },
  component: NotesToTasks,
});
