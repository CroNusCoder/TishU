import { quarterSchema } from "@tishu/shared";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { GoalsScreen } from "@/components/Goals";

export const Route = createFileRoute("/_app/goals/")({
  validateSearch: z.object({ quarter: quarterSchema.optional().catch(undefined) }),
  component: function GoalsRoute() {
    return <GoalsScreen quarter={Route.useSearch().quarter} />;
  },
});
