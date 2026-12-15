import { createFileRoute } from "@tanstack/react-router";
import { JobPage } from "@/components/Hiring";

// Step 5.12: an opening's public page and application form. Kept out of search engines.
export const Route = createFileRoute("/jobs/$publicId")({
  component: function JobRoute() {
    return <JobPage publicId={Route.useParams().publicId} />;
  },
});
