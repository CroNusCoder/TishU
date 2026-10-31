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

export const meResponseSchema = signedInSchema.extend({
  /** What the "Who can" table allows them, so screens can hide what would be refused. */
  can: z.object({ assignOthers: z.boolean(), editPrompts: z.boolean() }),
});
export type MeResponse = z.infer<typeof meResponseSchema>;
