import { createFileRoute } from "@tanstack/react-router";
import { PromptForm } from "@/components/PromptForm";

export const Route = createFileRoute("/_app/prompts/new")({ component: () => <PromptForm /> });
