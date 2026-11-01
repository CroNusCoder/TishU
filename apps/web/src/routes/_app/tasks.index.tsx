import { createFileRoute } from "@tanstack/react-router";
import { Tasks } from "@/components/Tasks";

export const Route = createFileRoute("/_app/tasks/")({ component: Tasks });
