import { createFileRoute } from "@tanstack/react-router";
import { WeeklyReviewsScreen } from "@/components/WeeklyReview";

export const Route = createFileRoute("/_app/review/")({ component: WeeklyReviewsScreen });
