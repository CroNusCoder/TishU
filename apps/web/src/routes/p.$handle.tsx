import { createFileRoute } from "@tanstack/react-router";
import { PortfolioPage } from "@/components/Certificates";

// Public, no sign-in, and only while its owner keeps it on (step 2.11).
export const Route = createFileRoute("/p/$handle")({
  component: function PortfolioRoute() {
    return <PortfolioPage handle={Route.useParams().handle} />;
  },
});
