import { MICROS_PER_USD } from "@tishu/shared";

/**
 * Step 4.01: the AI settings for one environment, read from its variables and the ANTHROPIC_API_KEY secret. Model names
 * and prices live in wrangler.jsonc, never in code, so a new model is a config change. When AI_ENABLED isn't "true"
 * or the key is missing, AI is off for every team in that environment.
 */

export type AiTier = "fast" | "smart";

export interface AiPrice {
  /** US dollars per million input tokens, which is also millionths of a dollar per token. */
  input: number;
  output: number;
}

export interface AiConfig {
  apiKey: string;
  baseUrl: string;
  models: Record<AiTier, string>;
  prices: Record<AiTier, AiPrice>;
  /** The default monthly budget for a team, which is also the most a team can set. */
  teamMonthlyBudgetMicros: number;
  /** Sent as `fallbacks` on smart-tier calls when set, so a refused answer is retried on another model. */
  smartFallbacks: string | null;
}

export interface AiEnv {
  AI_ENABLED?: string;
  ANTHROPIC_API_KEY?: string;
  /** Only for tests and a local stand-in. Defaults to Anthropic's API. */
  AI_BASE_URL?: string;
  AI_MODEL_FAST?: string;
  AI_MODEL_SMART?: string;
  /** "<input>/<output>" in US dollars per million tokens, as on Anthropic's pricing page. */
  AI_PRICE_FAST?: string;
  AI_PRICE_SMART?: string;
  AI_TEAM_MONTHLY_BUDGET_USD?: string;
  AI_SMART_FALLBACKS?: string;
}

export const ANTHROPIC_API = "https://api.anthropic.com";

function readPrice(value: string | undefined): AiPrice | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(value ?? "");
  if (!match) return null;
  return { input: Number(match[1]), output: Number(match[2]) };
}

/** The environment's AI settings, or null when AI is off or isn't fully set up there. */
export function aiConfig(env: AiEnv): AiConfig | null {
  if (env.AI_ENABLED !== "true") return null;
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const fast = env.AI_MODEL_FAST?.trim();
  const smart = env.AI_MODEL_SMART?.trim();
  const fastPrice = readPrice(env.AI_PRICE_FAST);
  const smartPrice = readPrice(env.AI_PRICE_SMART);
  const budget = Number(env.AI_TEAM_MONTHLY_BUDGET_USD);
  if (!apiKey || !fast || !smart || !fastPrice || !smartPrice) return null;
  if (!Number.isFinite(budget) || budget < 0) return null;
  return {
    apiKey,
    baseUrl: (env.AI_BASE_URL?.trim() || ANTHROPIC_API).replace(/\/$/, ""),
    models: { fast, smart },
    prices: { fast: fastPrice, smart: smartPrice },
    teamMonthlyBudgetMicros: Math.round(budget * MICROS_PER_USD),
    smartFallbacks: env.AI_SMART_FALLBACKS?.trim() || null,
  };
}

/** The estimated cost of one call in millionths of a dollar. */
export function costMicros(price: AiPrice, inputTokens: number, outputTokens: number) {
  return Math.round(inputTokens * price.input + outputTokens * price.output);
}

/**
 * A team's budget in force: its own when set, never above the environment's default, and (step 5.04) never above what
 * the team's plan gives.
 */
export function teamBudgetMicros(
  config: Pick<AiConfig, "teamMonthlyBudgetMicros">,
  own: number | null,
  planCapMicros = Number.POSITIVE_INFINITY,
) {
  const max = Math.min(config.teamMonthlyBudgetMicros, planCapMicros);
  if (own === null) return max;
  return Math.min(own, max);
}

/** The default (and largest) monthly budget for a team, read even when AI is off so the AI page can show it. */
export function defaultBudgetMicros(env: AiEnv) {
  const budget = Number(env.AI_TEAM_MONTHLY_BUDGET_USD);
  return Number.isFinite(budget) && budget >= 0 ? Math.round(budget * MICROS_PER_USD) : 0;
}
