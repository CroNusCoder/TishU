import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { GuideForm } from "@/components/GuideForm";
import { guideQuery } from "@/lib/guides";

export const Route = createFileRoute("/_app/guides/$id_/edit")({
  component: function EditGuideRoute() {
    const guide = useQuery(guideQuery(Route.useParams().id));
    if (guide.isError) {
      return (
        <p role="alert" className="p-5 text-base text-danger">
          We couldn&apos;t find that guide.
        </p>
      );
    }
    // The form starts from these values, so it waits for them.
    return guide.data ? <GuideForm guide={guide.data} /> : null;
  },
});
