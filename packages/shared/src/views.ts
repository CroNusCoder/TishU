import { z } from "zod";
import { idSchema } from "./members";

/**
 * Step 3.10: saved views on Tasks. A view is a name, a set of filters and a layout. It is the member's own unless an
 * owner, admin or lead shares it with the team. The filters are only ever applied to tasks the viewer may already see.
 */

export const VIEW_NAME_MAX = 60;
/** Views one member can keep. Shared views count against whoever made them. */
export const MAX_VIEWS = 50;

/** The Tasks board's columns, which double as the status filter. */
export const viewStatusSchema = z.enum(["todo", "doing", "review", "done"]);
export type ViewStatus = z.infer<typeof viewStatusSchema>;

/** When a task is due, in the team's timezone: the same buckets as Home, plus "no date". */
export const viewDueSchema = z.enum(["overdue", "today", "week", "later", "none"]);
export type ViewDue = z.infer<typeof viewDueSchema>;

export const viewLayoutSchema = z.enum(["board", "list"]);
export type ViewLayout = z.infer<typeof viewLayoutSchema>;

/** Tasks with nobody assigned. */
export const VIEW_NOBODY = "nobody";

export const viewFiltersSchema = z
  .object({
    projectId: idSchema.optional(),
    personId: z.union([idSchema, z.literal(VIEW_NOBODY)]).optional(),
    status: viewStatusSchema.optional(),
    skillId: idSchema.optional(),
    due: viewDueSchema.optional(),
  })
  .strict();
export type ViewFilters = z.infer<typeof viewFiltersSchema>;

const nameSchema = z.string().trim().min(1, "Give the view a name").max(VIEW_NAME_MAX);

export const createViewRequestSchema = z
  .object({
    name: nameSchema,
    filters: viewFiltersSchema,
    layout: viewLayoutSchema,
    shared: z.boolean().default(false),
  })
  .strict();
export type CreateViewRequest = z.input<typeof createViewRequestSchema>;

export const updateViewRequestSchema = z
  .object({
    name: nameSchema.optional(),
    filters: viewFiltersSchema.optional(),
    layout: viewLayoutSchema.optional(),
    shared: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");
export type UpdateViewRequest = z.input<typeof updateViewRequestSchema>;

export const savedViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  filters: viewFiltersSchema,
  layout: viewLayoutSchema,
  shared: z.boolean(),
  /** Made by the viewer. */
  mine: z.boolean(),
  /** May the viewer rename, change or delete it: their own, or a shared one for owners and admins. */
  canEdit: z.boolean(),
  ownerName: z.string(),
  updatedAt: z.number(),
});
export type SavedView = z.infer<typeof savedViewSchema>;

export const viewsResponseSchema = z.object({ views: z.array(savedViewSchema) });
export type ViewsResponse = z.infer<typeof viewsResponseSchema>;

/** Reads filters saved by an older version leniently: anything that no longer fits is dropped, not an error. */
export function readViewFilters(raw: unknown): ViewFilters {
  const object = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const filters: ViewFilters = {};
  for (const key of Object.keys(viewFiltersSchema.shape) as (keyof ViewFilters)[]) {
    const parsed = viewFiltersSchema.shape[key].safeParse(object[key]);
    if (parsed.success && parsed.data !== undefined) Object.assign(filters, { [key]: parsed.data });
  }
  return filters;
}
