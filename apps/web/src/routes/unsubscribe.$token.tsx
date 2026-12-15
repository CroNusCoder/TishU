import { createFileRoute } from "@tanstack/react-router";
import { UnsubscribePage } from "@/components/Unsubscribe";

// Public, no sign-in: the link at the foot of each digest email (step 5.02).
export const Route = createFileRoute("/unsubscribe/$token")({
  component: function UnsubscribeRoute() {
    return <UnsubscribePage token={Route.useParams().token} />;
  },
});
