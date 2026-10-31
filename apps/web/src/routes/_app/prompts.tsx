import { createFileRoute } from "@tanstack/react-router";
import { Screen } from "@/components/Screen";

export const Route = createFileRoute("/_app/prompts")({
  component: () => <Screen title="Prompts" />,
});
