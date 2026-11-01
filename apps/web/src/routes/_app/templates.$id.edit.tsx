import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { TemplateForm } from "@/components/TemplateForm";
import { templatesQuery } from "@/components/Templates";

export const Route = createFileRoute("/_app/templates/$id/edit")({
  component: function EditTemplateRoute() {
    const id = Route.useParams().id;
    const list = useQuery(templatesQuery);
    if (list.isError) {
      return (
        <p role="alert" className="p-5 text-base text-danger">
          We couldn&apos;t load that template.
        </p>
      );
    }
    const template = list.data?.templates.find((t) => t.id === id);
    if (list.data && !template) {
      return (
        <p role="alert" className="p-5 text-base text-danger">
          We couldn&apos;t find that template. It may have been archived.
        </p>
      );
    }
    // The form starts from these values, so it waits for them.
    return template ? <TemplateForm template={template} /> : null;
  },
});
