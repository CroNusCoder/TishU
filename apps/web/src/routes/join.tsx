import { createFileRoute } from "@tanstack/react-router";
import { Screen } from "@/components/Screen";

export const Route = createFileRoute("/join")({
  component: () => <Screen title="Join your team" />,
});
