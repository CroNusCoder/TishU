import { createFileRoute } from "@tanstack/react-router";
import { VerifyPage } from "@/components/Certificates";

// Public, no sign-in: anyone holding a certificate's link or QR code can check it (step 2.11).
export const Route = createFileRoute("/verify/$publicId")({
  component: function VerifyRoute() {
    return <VerifyPage publicId={Route.useParams().publicId} />;
  },
});
