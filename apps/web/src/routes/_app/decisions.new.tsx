import { idSchema } from "@tishu/shared";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DecisionFormScreen } from "@/components/Decisions";

export const Route = createFileRoute("/_app/decisions/new")({
  validateSearch: z.object({
    projectId: idSchema.optional().catch(undefined),
    taskId: idSchema.optional().catch(undefined),
    commentId: idSchema.optional().catch(undefined),
    supersedes: idSchema.optional().catch(undefined),
  }),
  component: function NewDecisionRoute() {
    const search = Route.useSearch();
    return (
      <DecisionFormScreen
        key={JSON.stringify(search)}
        projectId={search.projectId}
        taskId={search.taskId}
        commentId={search.commentId}
        supersedes={search.supersedes}
      />
    );
  },
});
