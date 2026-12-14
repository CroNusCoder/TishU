import { quarterSchema } from "@tishu/shared";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { GoalFormScreen } from "@/components/Goals";

export const Route = createFileRoute("/_app/goals/new")({
  validateSearch: z.object({ quarter: quarterSchema.optional().catch(undefined) }),
  component: function NewGoalRoute() {
    return <GoalFormScreen quarter={Route.useSearch().quarter} />;
  },
});
