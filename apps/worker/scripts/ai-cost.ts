// `pnpm ai:cost [--env staging|production]`. Step 4.01: the estimated cost of 100 typical calls for each AI feature.
//
// Builds a typical request for every feature, exactly as the client would send it, and counts its input tokens with
// Anthropic's free token-counting endpoint. Counting needs ANTHROPIC_API_KEY in your shell (never printed); without
// it the script estimates input tokens at four characters a token and says so. Output tokens can't be counted ahead
// of time, so it uses the assumptions below, which steps 4.02–4.08 will replace with figures from real usage.
// Models and prices come from wrangler.jsonc, as the Worker reads them. Nothing here sends a message to a model.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { AI_FEATURE_LABELS, type AiFeature, formatUsd } from "@tishu/shared";
import { z } from "zod";
import { ANTHROPIC_VERSION, buildRequestBody } from "../src/ai/client";
import { type AiEnv, aiConfig, costMicros } from "../src/ai/config";
import { AI_FEATURE_SETTINGS } from "../src/ai/features";

const { values } = parseArgs({ options: { env: { type: "string", default: "production" } } });

/** Strips // comments from wrangler.jsonc, outside strings. */
function readJsonc(path: string) {
  const text = readFileSync(path, "utf8").replace(
    /("(?:\\.|[^"\\])*")|\/\/[^\n]*/g,
    (_, str) => str ?? "",
  );
  return JSON.parse(text.replace(/,(\s*[}\]])/g, "$1")) as {
    vars: Record<string, string>;
    env: Record<string, { vars: Record<string, string> }>;
  };
}

const wrangler = readJsonc(new URL("../wrangler.jsonc", import.meta.url).pathname);
const vars = wrangler.env[values.env ?? "production"]?.vars;
if (!vars) throw new Error(`No environment named ${values.env} in wrangler.jsonc.`);
const key = process.env.ANTHROPIC_API_KEY?.trim();
const config = aiConfig({
  ...(vars as AiEnv),
  AI_ENABLED: "true",
  ANTHROPIC_API_KEY: key || "none",
});
if (!config)
  throw new Error("wrangler.jsonc is missing an AI model, price or budget for that environment.");

/** A paragraph of plain work text, repeated to the length a feature typically sends. */
const words =
  "Finish the onboarding checklist for the new design intern, share the brand files, book a call with the client " +
  "about the homepage copy, and write down what was agreed so the team can pick it up tomorrow. ";
const text = (chars: number) => words.repeat(Math.ceil(chars / words.length)).slice(0, chars);

/** Typical input sizes in characters and assumed output tokens (thinking and answer together). */
const TYPICAL: Record<AiFeature, { data: Record<string, number>; output: number }> = {
  task_from_sentence: { data: { sentence: 200, projects: 600, people: 300 }, output: 500 },
  explain: { data: { task: 1_500, guide: 3_000 }, output: 800 },
  translate: { data: { task: 2_000 }, output: 1_200 },
  notes_to_tasks: { data: { notes: 6_000, projects: 600, people: 300 }, output: 4_000 },
  pre_review: { data: { task: 1_500, guide: 3_000, submission: 4_000 }, output: 3_000 },
  ask_task: { data: { task: 1_500, guide: 4_000, question: 200 }, output: 700 },
  risk_radar: { data: { tasks: 10_000 }, output: 4_000 },
  draft_update: { data: { week: 8_000 }, output: 3_000 },
};

const answer = z.object({ draft: z.string(), notes: z.array(z.string()) });

async function inputTokens(body: Record<string, unknown>) {
  const counted = { model: body.model, system: body.system, messages: body.messages };
  if (!key) return { tokens: Math.ceil(JSON.stringify(counted).length / 4), counted: false };
  const res = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": key,
      "anthropic-version": ANTHROPIC_VERSION,
    },
    body: JSON.stringify(counted),
  });
  if (!res.ok) throw new Error(`Token counting failed with status ${res.status}.`);
  const json = (await res.json()) as { input_tokens: number };
  return { tokens: json.input_tokens, counted: true };
}

const rows: string[] = [];
let counted = true;
for (const feature of Object.keys(TYPICAL) as AiFeature[]) {
  const typical = TYPICAL[feature];
  const body = buildRequestBody(config, {
    feature,
    prompt: { id: feature, version: 0, text: text(1_200) },
    data: Object.entries(typical.data).map(([name, chars]) => ({ name, text: text(chars) })),
    task: "Do the task described above.",
    schema: answer,
  });
  const tier = AI_FEATURE_SETTINGS[feature].tier;
  const input = await inputTokens(body);
  counted &&= input.counted;
  const perCall = costMicros(config.prices[tier], input.tokens, typical.output);
  rows.push(
    [
      AI_FEATURE_LABELS[feature].padEnd(22),
      config.models[tier].padEnd(18),
      String(input.tokens).padStart(7),
      String(typical.output).padStart(7),
      formatUsd(perCall).padStart(9),
      formatUsd(perCall * 100).padStart(9),
    ].join("  "),
  );
}

console.log(
  `Environment: ${values.env}. Prices from wrangler.jsonc (US dollars per million tokens).`,
);
console.log(
  counted
    ? "Input tokens counted by Anthropic's token-counting endpoint."
    : "No ANTHROPIC_API_KEY in this shell, so input tokens are estimated at four characters a token.",
);
console.log("Output tokens are assumptions until real usage replaces them.\n");
console.log(
  ["Feature".padEnd(22), "Model".padEnd(18), "  Input", " Output", "Per call", "Per 100"].join(
    "  ",
  ),
);
for (const row of rows) console.log(row);
console.log(`\nTeam budget default: ${formatUsd(config.teamMonthlyBudgetMicros)} a month.`);
