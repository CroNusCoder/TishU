import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { GuideForm } from "@/components/GuideForm";

export const Route = createFileRoute("/_app/guides/new")({
  validateSearch: z.object({ project: z.string().optional() }),
  component: function NewGuideRoute() {
    return <GuideForm initialProjectId={Route.useSearch().project} />;
  },
});
