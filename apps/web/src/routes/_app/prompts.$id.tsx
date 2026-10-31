import { createFileRoute } from "@tanstack/react-router";
import { PromptDetail } from "@/components/PromptDetail";

export const Route = createFileRoute("/_app/prompts/$id")({
  component: function PromptRoute() {
    return <PromptDetail id={Route.useParams().id} />;
  },
});
