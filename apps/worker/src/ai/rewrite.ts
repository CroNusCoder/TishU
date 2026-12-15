import { languageName, MAX_AI_SOURCE } from "@tishu/shared";
import { z } from "zod";
import { sha256Hex } from "../lib/crypto";
import type { AiPrompt } from "./client";

/**
 * Step 4.03: "Explain simply" and "Translate". Before anything goes to the model, the parts that must never change
 * (code blocks, inline code, links, file names and task keys) are swapped for markers like ⟦K3⟧ and kept here. The
 * model sees only the markers; the originals go back in afterwards, byte for byte. An answer that loses, invents or
 * repeats a marker it shouldn't is thrown away rather than shown.
 */

/** In order: a later pattern never reaches inside an earlier one's match, because that text is already a marker. */
const KEEP_PATTERNS: readonly RegExp[] = [
  // Fenced code blocks, ``` or ~~~, through the closing fence or the end of the text.
  /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n {0,3}\2[`~]*[ \t]*(?=\n|$)|$(?![\s\S]))/gm,
  // Inline code.
  /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g,
  // Links and bare web addresses.
  /\bhttps?:\/\/[^\s<>()[\]]+[^\s<>()[\].,;:!?'"]/g,
  // Email-like and path-like file names with a known extension.
  /(?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cpp|cs|php|sh|bash|ps1|sql|md|mdx|json|jsonc|yml|yaml|toml|ini|env|lock|css|scss|html|xml|csv|tsv|txt|pdf|docx|xlsx|pptx|png|jpe?g|gif|svg|webp|zip)\b/g,
  // Task keys such as KOV-42.
  /\b[A-Z]{2,4}-\d+\b/g,
];

const MARKER = /⟦K(\d+)⟧/g;

export interface Protected {
  text: string;
  pieces: string[];
}

/** Swaps every part that must stay as written for a marker. */
export function protect(source: string): Protected {
  const pieces: string[] = [];
  // Markers already in the source would be mistaken for ours: they're kept as pieces too.
  let text = source.replace(MARKER, (match) => `⟦K${pieces.push(match) - 1}⟧`);
  for (const pattern of KEEP_PATTERNS) {
    text = text.replace(pattern, (match) => {
      if (/^⟦K\d+⟧$/.test(match)) return match;
      return `⟦K${pieces.push(match) - 1}⟧`;
    });
  }
  return { text, pieces };
}

/**
 * Puts the originals back. With `all`, every marker must come back exactly once (a translation keeps everything);
 * otherwise a marker may be left out or used again (an explanation may skip or repeat a command), but never invented.
 * Null when the answer broke those rules.
 */
export function restore(answer: string, pieces: readonly string[], all: boolean): string | null {
  const seen = new Array<number>(pieces.length).fill(0);
  let broken = false;
  const text = answer.replace(MARKER, (_match, index: string) => {
    const at = Number(index);
    const piece = pieces[at];
    if (piece === undefined) {
      broken = true;
      return "";
    }
    seen[at] = (seen[at] ?? 0) + 1;
    return piece;
  });
  if (broken) return null;
  if (all && seen.some((times) => times !== 1)) return null;
  return text;
}

/** A task as one markdown document: what the AI explains or translates. */
export function taskSource(task: {
  title: string;
  details: string | null;
  doneExample: string | null;
  checklist: readonly string[];
}) {
  const parts = [`# ${task.title}`];
  if (task.details?.trim()) parts.push(task.details.trim());
  if (task.doneExample?.trim()) parts.push(`## What done looks like\n\n${task.doneExample.trim()}`);
  if (task.checklist.length > 0) {
    parts.push(`## Checklist\n\n${task.checklist.map((item) => `- ${item}`).join("\n")}`);
  }
  return parts.join("\n\n");
}

export const guideSource = (guide: { title: string; bodyMd: string }) =>
  `# ${guide.title}\n\n${guide.bodyMd.trim()}`;

/** Longer sources are cut at a paragraph near the limit; the screen says the rest wasn't included. */
export function fitSource(source: string): { text: string; cut: boolean } {
  if (source.length <= MAX_AI_SOURCE) return { text: source, cut: false };
  const head = source.slice(0, MAX_AI_SOURCE);
  const paragraph = head.lastIndexOf("\n\n");
  return { text: paragraph > MAX_AI_SOURCE / 2 ? head.slice(0, paragraph) : head, cut: true };
}

const MARKER_RULE =
  "The material contains markers like ⟦K0⟧. Each stands for code, a command, a link, a file name or a task key that " +
  "must not change. Copy markers exactly as they are, never translate, explain inside or split them, and never make " +
  "up new ones. Keep markdown structure: headings, lists, links and line breaks.";

export const EXPLAIN_PROMPT: AiPrompt = {
  id: "explain",
  version: 1,
  text: [
    "Rewrite work instructions for a beginner, such as an intern in their first week.",
    "Say what to do, in order, as numbered steps. Explain each technical term in a short clause the first time it",
    "appears. Keep every fact, number, name and requirement; add none and drop none. Use short sentences and plain",
    "words. Write in the same language as the material.",
    MARKER_RULE,
    'Answer as {"markdown": "..."}.',
  ].join(" "),
};

export const EXPLAIN_TASK =
  'Explain the material in the "source" section simply, following the rules. Answer with the JSON only.';

export const TRANSLATE_PROMPT: AiPrompt = {
  id: "translate",
  version: 1,
  text: [
    "Translate work instructions faithfully. Keep the meaning, tone, numbers, names and structure; add nothing and",
    "leave nothing out. Product and tool names stay as they are.",
    MARKER_RULE,
    "Every marker in the material must appear exactly once in the translation.",
    'Answer as {"markdown": "..."}.',
  ].join(" "),
};

export const translateTask = (language: string) =>
  `Translate the material in the "source" section into ${languageName(language)}, following the rules. ` +
  "Answer with the JSON only.";

/** What the model sends back. */
export const rewriteAnswerSchema = z.object({ markdown: z.string() });

/** The cache key: anything that changes the answer changes the hash. */
export const rewriteHash = (prompt: AiPrompt, language: string, source: string) =>
  sha256Hex(JSON.stringify([prompt.id, prompt.version, language, source]));
