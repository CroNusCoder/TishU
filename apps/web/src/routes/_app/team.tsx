import { createFileRoute } from "@tanstack/react-router";
import { Team } from "@/components/Team";

export const Route = createFileRoute("/_app/team")({ component: Team });
