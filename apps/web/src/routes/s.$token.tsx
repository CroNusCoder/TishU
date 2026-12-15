import { createFileRoute } from "@tanstack/react-router";
import { SharePage } from "@/components/SharePage";

// Step 5.10: public, no sign-in. A read-only view of one branch, for whoever holds the link.
export const Route = createFileRoute("/s/$token")({
  component: function ShareRoute() {
    return <SharePage token={Route.useParams().token} />;
  },
});
