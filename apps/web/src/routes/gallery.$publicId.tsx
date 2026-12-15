import { createFileRoute } from "@tanstack/react-router";
import { GalleryTemplatePage } from "@/components/Gallery";

// Step 5.11: one approved template, public and indexable.
export const Route = createFileRoute("/gallery/$publicId")({
  component: function GalleryTemplateRoute() {
    return <GalleryTemplatePage publicId={Route.useParams().publicId} />;
  },
});
