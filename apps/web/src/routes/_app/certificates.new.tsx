import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { IssueCertificate } from "@/components/Certificates";

export const Route = createFileRoute("/_app/certificates/new")({
  validateSearch: z.object({ member: z.string().optional() }),
  component: function NewCertificateRoute() {
    return <IssueCertificate initialMemberId={Route.useSearch().member} />;
  },
});
