import { createFileRoute } from "@tanstack/react-router";
import { Members } from "@/components/Members";

export const Route = createFileRoute("/_app/admin")({ component: Members });
