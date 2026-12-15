import { createFileRoute } from "@tanstack/react-router";
import { WhatWeStorePage } from "@/components/Legal";

// Step 5.06: public, signed in or not.
export const Route = createFileRoute("/what-we-store")({ component: WhatWeStorePage });
