import { z } from "zod";
import { idSchema } from "./members";

const lineSchema = z.string().trim().max(2000).nullable().optional();

export const checkinRequestSchema = z.object({
  projectId: idSchema,
  done: lineSchema,
  blocked: lineSchema,
  next: lineSchema,
});
export type CheckinRequest = z.input<typeof checkinRequestSchema>;

export const checkinSchema = z.object({
  memberId: z.string(),
  memberName: z.string(),
  projectId: z.string(),
  projectName: z.string(),
  done: z.string().nullable(),
  blocked: z.string().nullable(),
  next: z.string().nullable(),
  createdAt: z.number(),
});
export type Checkin = z.infer<typeof checkinSchema>;

export const todayResponseSchema = z.object({
  /** The IST day this is about, as `YYYY-MM-DD`. */
  day: z.string(),
  /** Everyone expected to post. Admins can post, and aren't counted. */
  expected: z.number(),
  posted: z.number(),
  /** Your own check-in, wherever it is, so you can edit it. */
  mine: checkinSchema.nullable(),
  /** Today's check-ins on projects you can see. */
  feed: z.array(checkinSchema),
  /** Who hasn't posted yet. */
  missing: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type TodayResponse = z.infer<typeof todayResponseSchema>;
