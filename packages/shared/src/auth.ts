import { z } from "zod";
import { emailSchema, roleSchema } from "./members";

/** Local development only, until Google sign-in (step 1.06): sign in as the member invited with this address. */
export const devSignInRequestSchema = z.object({ email: emailSchema });
export type DevSignInRequest = z.input<typeof devSignInRequestSchema>;

const signedInSchema = z.object({
  member: z.object({
    id: z.string(),
    name: z.string(),
    role: roleSchema,
    endsOn: z.number().nullable(),
  }),
  team: z.object({ name: z.string() }),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
});

export const signInResponseSchema = signedInSchema;
export type SignInResponse = z.infer<typeof signInResponseSchema>;

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const quietHoursSchema = z.object({ start: timeSchema, end: timeSchema });

export const preferencesSchema = z.object({
  summary: z.boolean(),
  taskDone: z.boolean(),
  overdue: z.boolean(),
  quietHours: quietHoursSchema,
});
export type Preferences = z.infer<typeof preferencesSchema>;

export const updatePreferencesRequestSchema = preferencesSchema
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdatePreferencesRequest = z.input<typeof updatePreferencesRequestSchema>;

export const meResponseSchema = signedInSchema.extend({
  /** What the "Who can" table allows them, so screens can hide what would be refused. */
  can: z.object({ createTasks: z.boolean(), assignOthers: z.boolean(), editPrompts: z.boolean() }),
  preferences: preferencesSchema,
});
export type MeResponse = z.infer<typeof meResponseSchema>;
