import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { promptQuery } from "@/components/PromptDetail";
import { PromptForm } from "@/components/PromptForm";

export const Route = createFileRoute("/_app/prompts/$id_/edit")({
  component: function EditPromptRoute() {
    const prompt = useQuery(promptQuery(Route.useParams().id));
    if (prompt.isError) {
      return (
        <p role="alert" className="p-5 text-base text-danger">
          We couldn&apos;t find that prompt.
        </p>
      );
    }
    // The form starts from these values, so it waits for them.
    return prompt.data ? <PromptForm prompt={prompt.data} /> : null;
  },
});
