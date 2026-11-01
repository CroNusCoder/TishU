import { createFileRoute } from "@tanstack/react-router";
import { Notifications } from "@/components/Notifications";

export const Route = createFileRoute("/_app/notifications")({ component: Notifications });
