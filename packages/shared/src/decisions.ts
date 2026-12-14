import { z } from "zod";
import { isIsoDay } from "./dates";
import { idSchema } from "./members";

/**
 * Step 3.04: the decision log. A decision can be corrected for a day after it is recorded; after that it stands as
 * written, and a newer decision replaces it. Both stay visible, linked to each other.
 */

export const DECISION_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
export const MAX_DECISIONS_LISTED = 100;

/** Whether a decision recorded at `createdAt` can still be corrected at `now`. */
export const isDecisionEditable = (createdAt: number, now: number) =>
  now - createdAt < DECISION_EDIT_WINDOW_MS;

const daySchema = z.string().refine(isIsoDay, { message: "Use a date like 2026-12-31" });
const titleSchema = z
  .string()
  .trim()
  .min(1, { message: "Say what was decided in a few words" })
  .max(200);
const decisionSchemaText = z
  .string()
  .trim()
  .min(1, { message: "Write down the decision" })
  .max(5000);
const whySchema = z.string().trim().max(5000);

/** What can still change in the first 24 hours. Where it belongs and what it replaces are fixed once recorded. */
export const editDecisionRequestSchema = z
  .object({
    title: titleSchema,
    decisionMd: decisionSchemaText,
    whyMd: whySchema.default(""),
    decidedBy: idSchema,
    decidedOn: daySchema,
  })
  .strict();
export type EditDecisionRequest = z.input<typeof editDecisionRequestSchema>;

export const recordDecisionRequestSchema = editDecisionRequestSchema
  .extend({
    /** Null for a decision about the whole team. A task's decision belongs to the task's project. */
    projectId: idSchema.nullable(),
    taskId: idSchema.nullable().default(null),
    /** The decision this one replaces. It must be in the same project and not replaced already. */
    supersedesId: idSchema.nullable().default(null),
  })
  .strict();
export type RecordDecisionRequest = z.input<typeof recordDecisionRequestSchema>;

export const decisionsQuerySchema = z
  .object({ projectId: idSchema.optional(), taskId: idSchema.optional() })
  .strict();

const linkSchema = z.object({ id: z.string(), title: z.string() });

export const decisionSchema = z.object({
  id: z.string(),
  title: z.string(),
  decisionMd: z.string(),
  whyMd: z.string(),
  decidedBy: z.object({ id: z.string(), name: z.string() }),
  decidedOn: z.string(),
  project: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Null when there is no task, or the task has been archived. */
  task: z.object({ id: z.string(), key: z.string(), title: z.string() }).nullable(),
  /** The older decision this one replaced, when the reader can see it. */
  supersedes: linkSchema.nullable(),
  /** The newer decision that replaced this one, when the reader can see it. */
  supersededBy: linkSchema.nullable(),
  /** True once a newer decision replaced this one, even one the reader can't see. */
  superseded: z.boolean(),
  createdByName: z.string(),
  createdAt: z.number(),
  /** When the 24 hours for corrections end. */
  editableUntil: z.number(),
  canEdit: z.boolean(),
  canSupersede: z.boolean(),
});
export type Decision = z.infer<typeof decisionSchema>;

export const decisionsResponseSchema = z.object({
  decisions: z.array(decisionSchema),
  /** Whether the reader may record a decision here: for the team, or in the project asked about. */
  canRecord: z.boolean(),
});
export type DecisionsResponse = z.infer<typeof decisionsResponseSchema>;

export const decisionResponseSchema = z.object({ decision: decisionSchema });
export type DecisionResponse = z.infer<typeof decisionResponseSchema>;

/** A day as written on a decision: 14 Dec 2026. Days are stored as `YYYY-MM-DD` on the team's clock. */
export function formatDecisionDay(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** The search text for a decision: its title, the decision and why. */
export const decisionSearchText = (decision: {
  title: string;
  decisionMd: string;
  whyMd: string;
}) => [decision.title, decision.decisionMd, decision.whyMd].filter(Boolean).join(" ");
