import { createFileRoute } from "@tanstack/react-router";
import { UpdateScreen } from "@/components/Updates";

export const Route = createFileRoute("/_app/updates/$id")({
  component: function UpdateRoute() {
    return <UpdateScreen id={Route.useParams().id} />;
  },
});
