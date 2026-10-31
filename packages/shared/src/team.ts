import { z } from "zod";
import { idSchema, roleSchema } from "./members";

export const teamResponseSchema = z.object({
  name: z.string(),
  /** Only for admins. */
  teamCode: z.string().nullable(),
  settings: z.object({ internsCanEditPrompts: z.boolean(), internsCanAssign: z.boolean() }),
  youId: z.string(),
  members: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      role: roleSchema,
      isOwner: z.boolean(),
      joined: z.boolean(),
    }),
  ),
});
export type TeamResponse = z.infer<typeof teamResponseSchema>;

export const updateSettingsRequestSchema = z
  .object({
    internsCanEditPrompts: z.boolean().optional(),
    internsCanAssign: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0);
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;

export const PAIRING_CODE_LENGTH = 6;
export const PAIRING_CODE_MINUTES = 5;

export const pairingCodeResponseSchema = z.object({ code: z.string(), expiresAt: z.number() });
export type PairingCodeResponse = z.infer<typeof pairingCodeResponseSchema>;

export const pairRequestSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
  deviceName: z.string().trim().min(1).max(80).nullable().optional(),
});
export type PairRequest = z.input<typeof pairRequestSchema>;

// Thin for now. Steps 10, 12 and 19 add the rest of these APIs.

export const createTaskRequestSchema = z.object({
  projectId: idSchema,
  title: z.string().trim().min(1).max(200),
  assigneeId: idSchema.nullable().optional(),
});
export type CreateTaskRequest = z.input<typeof createTaskRequestSchema>;

export const updateTaskRequestSchema = z.object({ status: z.enum(["todo", "doing", "done"]) });
export const createCommentRequestSchema = z.object({ body: z.string().trim().min(1).max(5000) });

export const createPromptRequestSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().min(1).max(50_000),
  tag: z.string().trim().min(1).max(40).nullable().optional(),
});
export const updatePromptRequestSchema = z.object({
  body: z.string().min(1).max(50_000),
  note: z.string().trim().min(1).max(200).nullable().optional(),
});

export const checkinRequestSchema = z.object({
  projectId: idSchema,
  done: z.string().trim().max(2000).nullable().optional(),
  blocked: z.string().trim().max(2000).nullable().optional(),
  next: z.string().trim().max(2000).nullable().optional(),
});
