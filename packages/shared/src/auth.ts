import { z } from "zod";
import { languageCodeSchema } from "./ai";
import { billingWarningSchema } from "./billing";
import { teamDeletionSchema } from "./data-controls";
import { roleSchema } from "./members";
import { teamSettingsSchema } from "./permissions";
import { DEFAULT_TIME_ZONE } from "./timezone";

const signedInSchema = z.object({
  member: z.object({
    id: z.string(),
    name: z.string(),
    role: roleSchema,
    endsOn: z.number().nullable(),
  }),
  // Deadlines are typed and shown in the team's own timezone. Defaulted for a worker that predates step 1.11.
  team: z.object({ name: z.string(), timezone: z.string().default(DEFAULT_TIME_ZONE) }),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
});

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const quietHoursSchema = z.object({ start: timeSchema, end: timeSchema });

export const preferencesSchema = z.object({
  summary: z.boolean(),
  taskDone: z.boolean(),
  overdue: z.boolean(),
  quietHours: quietHoursSchema,
  /** Step 4.03: the language they'd rather read guides in, from the team's list. Null: as written. */
  preferredLanguage: languageCodeSchema.nullable(),
  /** Step 5.02: the daily summary by email too. Off until they turn it on. */
  emailSummary: z.boolean(),
  /** Step 5.02: an email when last week's review is ready. Off until they turn it on. */
  emailReview: z.boolean(),
});
export type Preferences = z.infer<typeof preferencesSchema>;

export const updatePreferencesRequestSchema = preferencesSchema
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdatePreferencesRequest = z.input<typeof updatePreferencesRequestSchema>;

export const meResponseSchema = signedInSchema.extend({
  /**
   * What `can()` needs besides their id and role, so screens hide what would be refused: the team's switches and a
   * lead's own branches.
   */
  actor: z.object({ settings: teamSettingsSchema, ownBranchIds: z.array(z.string()) }),
  preferences: preferencesSchema,
  /** Step 5.05: an owner's failed-payment banner. Defaulted for a worker that predates it. */
  billing: billingWarningSchema.default(null),
  /** Step 5.06: set while the team is waiting to be deleted. Defaulted for a worker that predates it. */
  deletion: teamDeletionSchema.default(null),
  /** Step 5.07: the people running TishU have paused the team. It is read-only until they restore it. */
  suspended: z.boolean().default(false),
});
export type MeResponse = z.infer<typeof meResponseSchema>;
