import { createFileRoute } from "@tanstack/react-router";
import { Calendar } from "@/components/Calendar";

export const Route = createFileRoute("/_app/tasks/calendar")({ component: Calendar });
