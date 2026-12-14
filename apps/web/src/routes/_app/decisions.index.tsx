import { idSchema } from "@tishu/shared";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { DecisionsScreen } from "@/components/Decisions";

export const Route = createFileRoute("/_app/decisions/")({
  validateSearch: z.object({ projectId: idSchema.optional().catch(undefined) }),
  component: function DecisionsRoute() {
    return <DecisionsScreen projectId={Route.useSearch().projectId} />;
  },
});
