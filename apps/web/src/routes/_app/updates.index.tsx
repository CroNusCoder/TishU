import { createFileRoute } from "@tanstack/react-router";
import { UpdatesScreen } from "@/components/Updates";

export const Route = createFileRoute("/_app/updates/")({ component: UpdatesScreen });
