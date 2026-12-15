import {
  idSchema,
  VIEW_NOBODY,
  viewDueSchema,
  viewLayoutSchema,
  viewStatusSchema,
} from "@tishu/shared";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { Tasks } from "@/components/Tasks";

// Step 3.10: the filters live in the address, so a filtered board can be bookmarked, and the palette can open a
// project's or a person's tasks. Anything that doesn't fit is dropped rather than shown as an error.
export const Route = createFileRoute("/_app/tasks/")({
  validateSearch: z.object({
    project: idSchema.optional().catch(undefined),
    person: z
      .union([idSchema, z.literal(VIEW_NOBODY)])
      .optional()
      .catch(undefined),
    status: viewStatusSchema.optional().catch(undefined),
    skill: idSchema.optional().catch(undefined),
    due: viewDueSchema.optional().catch(undefined),
    layout: viewLayoutSchema.optional().catch(undefined),
    view: idSchema.optional().catch(undefined),
  }),
  component: function TasksRoute() {
    return <Tasks search={Route.useSearch()} />;
  },
});
