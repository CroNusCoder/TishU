import { z } from "zod";
import { isIsoDay } from "./dates";
import { planIdSchema } from "./plans";
import { TEAM_SIZES } from "./waitlist";

/**
 * Step 5.07: the operator console. Whoever runs TishU sees each team's numbers (plan, people, last active day,
 * storage, AI spend, requests) and can grant a plan, suspend a team and approve the waitlist. They never see a team's
 * work: no task text, guides, comments, files or names of people. Every answer here is a strict object, so a field
 * that carries content can't slip in, and a test checks every operator answer against a team full of marked text.
 *
 * Support inside a team's work happens only when its owner invites the operator as a guest, like anyone else.
 */

export const OPERATOR_PAGE_SIZE = 40;
export const OPERATOR_NOTE_MAX = 300;

export const operatorMeSchema = z.strictObject({
  email: z.string(),
  /** When this operator session ends, UTC ms. It never slides: sign in again after. */
  expiresAt: z.number().int(),
  /** Whether request counts are set up on this deployment (docs/deploy-setup.md). */
  requestCounts: z.boolean(),
});
export type OperatorMe = z.infer<typeof operatorMeSchema>;

export const operatorTeamSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  timezone: z.string(),
  createdAt: z.number().int(),
  /** The plan in force today, the plan stored, and when a granted plan ends. */
  plan: planIdSchema,
  storedPlan: planIdSchema,
  planUntil: z.number().int().nullable(),
  billingStatus: z.string().nullable(),
  /** Active and invited people, and guests, as the plan counts them. */
  members: z.number().int().nonnegative(),
  guests: z.number().int().nonnegative(),
  /** The newest day anyone used the team, in its own time zone. Null when nobody has signed in yet. */
  lastActiveDay: z.string().nullable(),
  storageBytes: z.number().int().nonnegative(),
  /** AI spend this month in the team's time zone, in millionths of a US dollar. */
  aiMonthMicros: z.number().int().nonnegative(),
  /** API requests over the last 7 days. Null when request counts aren't set up. */
  requests7d: z.number().int().nonnegative().nullable(),
  suspendedAt: z.number().int().nullable(),
  deletionDueAt: z.number().int().nullable(),
});
export type OperatorTeam = z.infer<typeof operatorTeamSchema>;

export const operatorTeamsQuerySchema = z.strictObject({
  /** The last team id of the previous page: teams come newest first. */
  cursor: z.string().max(64).optional(),
  /** Part of a team's name, or its id. */
  q: z.string().trim().max(100).optional(),
});

export const operatorTeamsResponseSchema = z.strictObject({
  teams: z.array(operatorTeamSchema),
  nextCursor: z.string().nullable(),
});
export type OperatorTeamsResponse = z.infer<typeof operatorTeamsResponseSchema>;

export const operatorTeamResponseSchema = z.strictObject({ team: operatorTeamSchema });
export type OperatorTeamResponse = z.infer<typeof operatorTeamResponseSchema>;

const reasonSchema = z.string().trim().min(1).max(OPERATOR_NOTE_MAX);

export const operatorGrantPlanRequestSchema = z.strictObject({
  plan: planIdSchema,
  /** The last day the plan holds, in the team's time zone. Null: no end. Ignored for the free plan. */
  until: z
    .string()
    .refine((day) => isIsoDay(day), "A day as YYYY-MM-DD")
    .nullable(),
  /** Why, for the operator audit log. */
  reason: reasonSchema,
});
export type OperatorGrantPlanRequest = z.infer<typeof operatorGrantPlanRequestSchema>;

export const operatorSuspendRequestSchema = z.strictObject({ reason: reasonSchema });
export type OperatorSuspendRequest = z.infer<typeof operatorSuspendRequestSchema>;

export const operatorWaitlistQuerySchema = z.strictObject({
  status: z.enum(["waiting", "approved"]).default("waiting"),
  cursor: z.string().max(64).optional(),
});

export const operatorWaitlistEntrySchema = z.strictObject({
  id: z.string(),
  email: z.string(),
  teamSize: z.enum(TEAM_SIZES),
  /** What they wrote when they signed up, to the people running TishU. */
  note: z.string(),
  createdAt: z.number().int(),
  approvedAt: z.number().int().nullable(),
});
export type OperatorWaitlistEntry = z.infer<typeof operatorWaitlistEntrySchema>;

export const operatorWaitlistResponseSchema = z.strictObject({
  entries: z.array(operatorWaitlistEntrySchema),
  nextCursor: z.string().nullable(),
});
export type OperatorWaitlistResponse = z.infer<typeof operatorWaitlistResponseSchema>;

export const OPERATOR_ACTIONS = [
  "operator.signed_in",
  "operator.signed_out",
  "team.plan_granted",
  "team.suspended",
  "team.unsuspended",
  "waitlist.approved",
  // Step 5.08: the banner everyone sees.
  "status.note_set",
  "status.note_cleared",
  // Step 5.11: the public template gallery.
  "gallery.approved",
  "gallery.rejected",
  "gallery.removed",
] as const;
export type OperatorAction = (typeof OPERATOR_ACTIONS)[number];

export const operatorAuditEntrySchema = z.strictObject({
  id: z.string(),
  operatorEmail: z.string(),
  action: z.enum(OPERATOR_ACTIONS),
  teamId: z.string().nullable(),
  target: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()).nullable(),
  at: z.number().int(),
});
export type OperatorAuditEntry = z.infer<typeof operatorAuditEntrySchema>;

export const operatorAuditQuerySchema = z.strictObject({
  cursor: z.string().max(64).optional(),
});

export const operatorAuditResponseSchema = z.strictObject({
  entries: z.array(operatorAuditEntrySchema),
  nextCursor: z.string().nullable(),
});
export type OperatorAuditResponse = z.infer<typeof operatorAuditResponseSchema>;

export const OPERATOR_ACTION_LABELS: Record<OperatorAction, string> = {
  "operator.signed_in": "Signed in",
  "operator.signed_out": "Signed out",
  "team.plan_granted": "Granted a plan",
  "team.suspended": "Suspended a team",
  "team.unsuspended": "Restored a team",
  "waitlist.approved": "Approved a waitlist signup",
  "status.note_set": "Set the status note",
  "status.note_cleared": "Cleared the status note",
  "gallery.approved": "Approved a gallery template",
  "gallery.rejected": "Turned down a gallery template",
  "gallery.removed": "Removed a gallery template",
};
