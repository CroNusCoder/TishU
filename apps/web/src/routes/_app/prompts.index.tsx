import { createFileRoute } from "@tanstack/react-router";
import { Prompts } from "@/components/Prompts";

export const Route = createFileRoute("/_app/prompts/")({ component: Prompts });
