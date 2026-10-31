import { createFileRoute } from "@tanstack/react-router";
import { Screen } from "@/components/Screen";

export const Route = createFileRoute("/_app/tasks")({ component: () => <Screen title="Tasks" /> });
