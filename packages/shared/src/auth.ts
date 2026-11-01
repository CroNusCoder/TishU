import { z } from "zod";
import { roleSchema } from "./members";

export const joinRequestSchema = z.object({
  teamCode: z.string().min(1).max(64),
  memberCode: z.string().min(1).max(32),
  deviceName: z.string().trim().min(1).max(80).nullable().optional(),
});
export type JoinRequest = z.input<typeof joinRequestSchema>;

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

export const joinResponseSchema = signedInSchema;
export type JoinResponse = z.infer<typeof joinResponseSchema>;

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
  can: z.object({ assignOthers: z.boolean(), editPrompts: z.boolean() }),
  preferences: preferencesSchema,
});
export type MeResponse = z.infer<typeof meResponseSchema>;
