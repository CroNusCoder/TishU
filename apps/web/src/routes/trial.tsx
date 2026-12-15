import { createFileRoute } from "@tanstack/react-router";
import { TrialPage } from "@/components/Hiring";

// Step 5.12: an applicant's trial task, reached with a trial pass. Not part of the app: no session, no team.
export const Route = createFileRoute("/trial")({ component: TrialPage });
