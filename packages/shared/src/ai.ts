import { z } from "zod";

/**
 * Step 4.01: the AI layer's shared words. Every AI feature in phase 4 calls one function on the Worker
 * (`apps/worker/src/ai/client.ts`), which checks the deployment's and the team's switches and budgets first. The names
 * here are what the AI page shows and what a feature tells a person when it can't run.
 */

/** Every AI feature, one per step of phase 4. Usage is recorded under these names. */
export const AI_FEATURES = [
  "task_from_sentence",
  "explain",
  "translate",
  "notes_to_tasks",
  "pre_review",
  "ask_task",
  "risk_radar",
  "draft_update",
] as const;
export const aiFeatureSchema = z.enum(AI_FEATURES);
export type AiFeature = z.infer<typeof aiFeatureSchema>;

export const AI_FEATURE_LABELS: Record<AiFeature, string> = {
  task_from_sentence: "Tasks from a sentence",
  explain: "Explain simply",
  translate: "Translate",
  notes_to_tasks: "Notes to tasks",
  pre_review: "Pre-review",
  ask_task: "Ask on a task",
  risk_radar: "Risk radar",
  draft_update: "Drafted updates",
};

/**
 * Why an AI answer didn't come. The first three are known before a call and show on the AI status; the rest end one
 * call. None of them stops the action the person was doing: they can always carry on by hand.
 */
export const AI_UNAVAILABLE_REASONS = [
  "off",
  "team_off",
  "budget",
  "daily_limit",
  "timeout",
  "refused",
  "invalid_answer",
  "failed",
] as const;
export const aiUnavailableReasonSchema = z.enum(AI_UNAVAILABLE_REASONS);
export type AiUnavailableReason = z.infer<typeof aiUnavailableReasonSchema>;

/** What a person reads when an AI feature can't help. */
export const AI_UNAVAILABLE_MESSAGES: Record<AiUnavailableReason, string> = {
  off: "AI isn't available here.",
  team_off: "AI is off for this team. The owner can turn it on in Team › AI.",
  budget: "AI budget used for this month",
  daily_limit: "You've used this AI feature as often as it allows today. It's back tomorrow.",
  timeout: "The AI took too long to answer. Try again, or carry on without it.",
  refused: "The AI couldn't help with this one. Carry on without it.",
  invalid_answer:
    "The AI's answer didn't make sense, so it was left out. Try again, or carry on without it.",
  failed: "The AI couldn't be reached. Try again, or carry on without it.",
};

/** The body of an error reply from an AI feature: the usual error shape with the reason. */
export const aiErrorBodySchema = z.object({
  error: z.literal("ai_unavailable"),
  reason: aiUnavailableReasonSchema,
  message: z.string(),
});
export type AiErrorBody = z.infer<typeof aiErrorBodySchema>;

/** `GET /api/ai/status`, for every signed-in person: whether AI features can be offered right now. */
export const aiStatusResponseSchema = z.object({
  available: z.boolean(),
  reason: z.enum(["off", "team_off", "budget"]).nullable(),
});
export type AiStatusResponse = z.infer<typeof aiStatusResponseSchema>;

/** Money is kept in millionths of a US dollar, so sums stay whole numbers. */
export const MICROS_PER_USD = 1_000_000;

export const usdFromMicros = (micros: number) => micros / MICROS_PER_USD;

/** "$0.42", "$12.00", or "<$0.01" for a cost too small to show in cents. */
export function formatUsd(micros: number) {
  if (micros > 0 && micros < 5_000) return "<$0.01";
  return `$${usdFromMicros(micros).toFixed(2)}`;
}

const usageRowSchema = z.object({
  calls: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costMicros: z.number().int(),
});

/** `GET /api/ai`, for owners and admins: this month's AI use and the team's switch and budget. */
export const aiOverviewResponseSchema = z.object({
  /** False when the deployment has AI turned off or has no API key, whatever the team's switch says. */
  deploymentReady: z.boolean(),
  teamEnabled: z.boolean(),
  /** The team's own budget, or null when it uses the deployment's default. */
  budgetMicros: z.number().int().nullable(),
  /** The budget in force: the team's own or the default. */
  effectiveBudgetMicros: z.number().int(),
  /** The most a team may set, which is also the default. */
  maxBudgetMicros: z.number().int(),
  spentMicros: z.number().int(),
  /** This month in the team's timezone, as UTC milliseconds. */
  month: z.object({ start: z.number().int(), end: z.number().int() }),
  byFeature: z.array(usageRowSchema.extend({ feature: z.string() })),
  byPerson: z.array(
    usageRowSchema.extend({ memberId: z.string().nullable(), name: z.string().nullable() }),
  ),
  /** Whether this person may change the switch and the budget. */
  canManage: z.boolean(),
});
export type AiOverviewResponse = z.infer<typeof aiOverviewResponseSchema>;

/** Most a team's monthly budget field accepts, as a sanity bound. The deployment's own cap is usually far lower. */
export const AI_BUDGET_FIELD_MAX_USD = 10_000;

export const updateAiRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    /** US dollars, to the cent. Null goes back to the deployment's default. */
    monthlyBudgetUsd: z
      .number()
      .min(0)
      .max(AI_BUDGET_FIELD_MAX_USD)
      .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Use whole cents")
      .nullable()
      .optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");
export type UpdateAiRequest = z.infer<typeof updateAiRequestSchema>;
