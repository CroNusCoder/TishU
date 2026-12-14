import { z } from "zod";
import { idSchema } from "./members";

/** Each of the three answers, in Markdown. */
export const CHECKIN_TEXT_MAX = 2000;
const lineSchema = z.string().trim().max(CHECKIN_TEXT_MAX).nullable().optional();

export const checkinRequestSchema = z.object({
  projectId: idSchema,
  done: lineSchema,
  blocked: lineSchema,
  next: lineSchema,
});
export type CheckinRequest = z.input<typeof checkinRequestSchema>;

export const checkinSchema = z.object({
  id: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  /** The team day it is for, as `YYYY-MM-DD`. */
  day: z.string(),
  done: z.string().nullable(),
  blocked: z.string().nullable(),
  next: z.string().nullable(),
  /** Still flagged: it said what blocks them, and nobody has cleared it yet. */
  isBlocked: z.boolean(),
  /** Who marked it resolved, when someone did. Posting an unblocked check-in clears the flag without a name. */
  resolvedByName: z.string().nullable(),
  resolvedAt: z.number().nullable(),
  /** Whether the person asking may mark it resolved. */
  canResolve: z.boolean(),
  createdAt: z.number(),
  /** Last edited, when it was edited after it was first posted. */
  updatedAt: z.number().nullable(),
});
export type Checkin = z.infer<typeof checkinSchema>;

export const todayResponseSchema = z.object({
  /** The team day this is about, in the team's time zone, as `YYYY-MM-DD`. */
  day: z.string(),
  /** The team's time zone, so times show the same for everyone. */
  timeZone: z.string(),
  /**
   * Everyone expected to post that you can see: leads and members who share a project with you (everyone, for owners
   * and admins). Owners, admins and guests aren't counted.
   */
  expected: z.number(),
  posted: z.number(),
  /** Your own check-in for today, wherever it is, so you can edit it. */
  mine: checkinSchema.nullable(),
  /** Today's check-ins on projects you can see. */
  feed: z.array(checkinSchema),
  /** Who hasn't posted yet, among those counted in `expected`. */
  missing: z.array(z.object({ id: z.string(), name: z.string() })),
  /**
   * Blocked check-ins from today or yesterday that are still flagged and that you may resolve: owners and admins see
   * them all, a lead those in their own branches, everyone else none.
   */
  flagged: z.array(checkinSchema),
});
export type TodayResponse = z.infer<typeof todayResponseSchema>;

export const postCheckinResponseSchema = z.object({ id: z.string(), day: z.string() });
export type PostCheckinResponse = z.infer<typeof postCheckinResponseSchema>;

export const resolveCheckinResponseSchema = z.object({
  id: z.string(),
  isBlocked: z.literal(false),
});
export type ResolveCheckinResponse = z.infer<typeof resolveCheckinResponseSchema>;
