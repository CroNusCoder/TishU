import { createFileRoute } from "@tanstack/react-router";
import { GuideDetail } from "@/components/GuideDetail";

export const Route = createFileRoute("/_app/guides/$id")({
  component: function GuideRoute() {
    return <GuideDetail id={Route.useParams().id} />;
  },
});
