import { createFileRoute } from "@tanstack/react-router";
import { ShippedScreen } from "@/components/Shipped";

export const Route = createFileRoute("/_app/shipped")({
  component: ShippedScreen,
});
