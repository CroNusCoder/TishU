import { createFileRoute } from "@tanstack/react-router";
import { CertificatesScreen } from "@/components/Certificates";

export const Route = createFileRoute("/_app/certificates/")({ component: CertificatesScreen });
