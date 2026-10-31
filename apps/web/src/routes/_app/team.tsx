import { createFileRoute } from "@tanstack/react-router";
import { Screen } from "@/components/Screen";
import { ThemeSwitch } from "@/components/ThemeSwitch";

export const Route = createFileRoute("/_app/team")({
  component: () => (
    <Screen title="Team">
      <ThemeSwitch />
    </Screen>
  ),
});
