import { createFileRoute } from "@tanstack/react-router";
import { WeeklyReviewScreen } from "@/components/WeeklyReview";

export const Route = createFileRoute("/_app/review/$id")({
  component: function WeeklyReviewRoute() {
    return <WeeklyReviewScreen id={Route.useParams().id} />;
  },
});
