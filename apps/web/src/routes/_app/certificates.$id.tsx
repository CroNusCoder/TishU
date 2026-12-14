import { createFileRoute } from "@tanstack/react-router";
import { CertificateView } from "@/components/Certificates";

export const Route = createFileRoute("/_app/certificates/$id")({
  component: function CertificateRoute() {
    return <CertificateView id={Route.useParams().id} />;
  },
});
