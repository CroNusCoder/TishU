import type { AiFeature } from "@tishu/shared";
import type { AiTier } from "./config";

/**
 * Step 4.01: how each AI feature calls the model. The tier picks the model from the environment (AI_MODEL_FAST or
 * AI_MODEL_SMART). `perDay` is how many calls one person may make to the feature in a day, in the team's timezone,
 * whatever the outcome, so a loop or a stuck button can't run up the bill. Steps 4.02–4.08 may tune these.
 */
export interface AiFeatureSettings {
  tier: AiTier;
  /** How hard the model thinks. Lower is cheaper and faster. */
  effort: "low" | "medium" | "high";
  /** Room for thinking and the answer together. */
  maxTokens: number;
  timeoutMs: number;
  perDay: number;
}

export const AI_FEATURE_SETTINGS: Record<AiFeature, AiFeatureSettings> = {
  task_from_sentence: {
    tier: "fast",
    effort: "low",
    maxTokens: 4_000,
    timeoutMs: 20_000,
    perDay: 60,
  },
  // Step 4.03: a source can be 24,000 characters, and Indian scripts take several times the tokens of English.
  explain: { tier: "fast", effort: "low", maxTokens: 8_000, timeoutMs: 45_000, perDay: 40 },
  translate: { tier: "fast", effort: "low", maxTokens: 24_000, timeoutMs: 90_000, perDay: 40 },
  notes_to_tasks: {
    tier: "smart",
    effort: "medium",
    maxTokens: 16_000,
    timeoutMs: 60_000,
    perDay: 15,
  },
  pre_review: { tier: "smart", effort: "medium", maxTokens: 16_000, timeoutMs: 60_000, perDay: 20 },
  ask_task: { tier: "fast", effort: "low", maxTokens: 4_000, timeoutMs: 20_000, perDay: 40 },
  // Step 4.07: a sentence for each of at most ten tasks, from their titles and reasons: small and quick.
  risk_radar: { tier: "fast", effort: "low", maxTokens: 6_000, timeoutMs: 30_000, perDay: 10 },
  draft_update: {
    tier: "smart",
    effort: "medium",
    maxTokens: 16_000,
    timeoutMs: 60_000,
    perDay: 10,
  },
};
