import { createFileRoute } from "@tanstack/react-router";
import { TemplateForm } from "@/components/TemplateForm";

export const Route = createFileRoute("/_app/templates/new")({ component: () => <TemplateForm /> });
