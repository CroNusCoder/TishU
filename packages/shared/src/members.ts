import { z } from "zod";
import { isIsoDay } from "./dates";

export const ROLES = ["admin", "member", "intern"] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

export const CODE_EXPIRY_HOURS = [24, 48, 168] as const;
export const DEFAULT_CODE_EXPIRY_HOURS = 48;
const codeExpiryHoursSchema = z.union([
  z.literal(CODE_EXPIRY_HOURS[0]),
  z.literal(CODE_EXPIRY_HOURS[1]),
  z.literal(CODE_EXPIRY_HOURS[2]),
]);

export const idSchema = z
  .string()
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export const addMemberRequestSchema = z.object({
  name: z.string().trim().min(1).max(80),
  role: roleSchema,
  projectIds: z.array(idSchema).max(200).default([]),
  endsOn: z.string().refine(isIsoDay, "Not a date").nullable().optional(),
  email: z.email().max(254).nullable().optional(),
  codeExpiresInHours: codeExpiryHoursSchema.default(DEFAULT_CODE_EXPIRY_HOURS),
});
export type AddMemberRequest = z.input<typeof addMemberRequestSchema>;

export const regenerateCodeRequestSchema = z.object({
  codeExpiresInHours: codeExpiryHoursSchema.default(DEFAULT_CODE_EXPIRY_HOURS),
});
export type RegenerateCodeRequest = z.input<typeof regenerateCodeRequestSchema>;

export const memberSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  role: roleSchema,
  status: z.enum(["invited", "active", "revoked"]),
  endsOn: z.number().nullable(),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  deviceCount: z.number(),
  codeExpiresAt: z.number().nullable(),
});
export type MemberSummary = z.infer<typeof memberSummarySchema>;

export const listMembersResponseSchema = z.object({
  youId: z.string(),
  members: z.array(memberSummarySchema),
});

export const memberOptionsResponseSchema = z.object({
  teamName: z.string(),
  teamCode: z.string(),
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
});

export const memberCodeResponseSchema = z.object({
  member: memberSummarySchema,
  code: z.string(),
  teamCode: z.string(),
  expiresAt: z.number(),
});
export type MemberCodeResponse = z.infer<typeof memberCodeResponseSchema>;

export const okResponseSchema = z.object({ ok: z.literal(true) });
