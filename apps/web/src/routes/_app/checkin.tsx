import { createFileRoute } from "@tanstack/react-router";
import { CheckIn } from "@/components/CheckIn";

export const Route = createFileRoute("/_app/checkin")({ component: CheckIn });
