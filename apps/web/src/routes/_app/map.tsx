import { createFileRoute } from "@tanstack/react-router";
import { ProjectMap } from "@/components/ProjectMap";

export const Route = createFileRoute("/_app/map")({ component: ProjectMap });
