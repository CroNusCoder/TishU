import { createFileRoute } from "@tanstack/react-router";
import { TermsPage } from "@/components/Legal";

// Step 5.06: public, signed in or not.
export const Route = createFileRoute("/terms")({ component: TermsPage });
