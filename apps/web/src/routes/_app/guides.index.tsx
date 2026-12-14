import { createFileRoute } from "@tanstack/react-router";
import { Guides } from "@/components/Guides";

export const Route = createFileRoute("/_app/guides/")({ component: Guides });
