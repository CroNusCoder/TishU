import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PromptFill } from "@/components/PromptFill";

export const Route = createFileRoute("/_app/prompts/$id_/fill")({
  validateSearch: z.object({ version: z.coerce.number().int().positive().optional() }),
  component: function FillRoute() {
    return <PromptFill id={Route.useParams().id} version={Route.useSearch().version} />;
  },
});
