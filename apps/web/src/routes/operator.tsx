import { createFileRoute } from "@tanstack/react-router";
import { OperatorPage } from "@/components/Operator";

// Step 5.07: TishU's operator console. Outside the app's shell: it has its own sign-in, and no team.
export const Route = createFileRoute("/operator")({ component: OperatorPage });
