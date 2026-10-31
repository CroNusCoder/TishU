import { z } from "zod";

const titleSchema = z.string().trim().min(1).max(200);
const bodySchema = z.string().min(1).max(50_000);
const tagSchema = z.string().trim().min(1).max(40).nullable();
const noteSchema = z.string().trim().min(1).max(200).nullable();

export const createPromptRequestSchema = z.object({
  title: titleSchema,
  body: bodySchema,
  tag: tagSchema.optional(),
});
export type CreatePromptRequest = z.input<typeof createPromptRequestSchema>;

export const updatePromptRequestSchema = z
  .object({
    title: titleSchema.optional(),
    tag: tagSchema.optional(),
    body: bodySchema.optional(),
    note: noteSchema.optional(),
  })
  .strict()
  .refine((b) => b.title !== undefined || b.tag !== undefined || b.body !== undefined);
export type UpdatePromptRequest = z.input<typeof updatePromptRequestSchema>;

export const restorePromptRequestSchema = z.object({ version: z.number().int().positive() });

export const saveAnswersRequestSchema = z.object({
  values: z
    .record(z.string().min(1).max(60), z.string().max(5000))
    .refine((values) => Object.keys(values).length <= 50),
});

export const promptSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  tag: z.string().nullable(),
  currentVersion: z.number(),
  currentVersionId: z.string(),
  body: z.string(),
  authorId: z.string(),
  authorName: z.string(),
  updatedAt: z.number(),
});
export type PromptSummary = z.infer<typeof promptSummarySchema>;

export const listPromptsResponseSchema = z.object({ prompts: z.array(promptSummarySchema) });
export type ListPromptsResponse = z.infer<typeof listPromptsResponseSchema>;

export const promptDetailSchema = promptSummarySchema.extend({
  usedInTasks: z.number(),
  versions: z.array(
    z.object({
      id: z.string(),
      version: z.number(),
      body: z.string(),
      note: z.string().nullable(),
      authorName: z.string(),
      authorId: z.string(),
      createdAt: z.number(),
    }),
  ),
  /** This member's remembered answers, if they chose to keep them. */
  answers: z.record(z.string(), z.string()).nullable(),
});
export type PromptDetail = z.infer<typeof promptDetailSchema>;

export const promptVersionResponseSchema = z.object({ version: z.number() });

export type PromptSegment = { text: string; variable?: string };

/**
 * Anything in `{curly braces}` is a variable. Only the innermost braces count, so `{a{b}}` has the variable `b`. A brace
 * that never closes is plain text. So is anything spanning lines, or holding quotes or colons: that's JSON or code in the
 * prompt, not a blank to fill in.
 */
const VARIABLE = /\{([^{}\n"':]{1,60})\}/g;

/** Splits a prompt into plain text and variables, so screens can highlight them. Joining the text gives the prompt back. */
export function splitPrompt(body: string): PromptSegment[] {
  const segments: PromptSegment[] = [];
  let from = 0;
  for (const match of body.matchAll(VARIABLE)) {
    const name = match[1]?.trim();
    if (!name) continue;
    if (match.index > from) segments.push({ text: body.slice(from, match.index) });
    segments.push({ text: match[0], variable: name });
    from = match.index + match[0].length;
  }
  if (from < body.length) segments.push({ text: body.slice(from) });
  return segments;
}

/** Each variable once, in the order they first appear. */
export function promptVariables(body: string) {
  return [...new Set(splitPrompt(body).flatMap((s) => (s.variable ? [s.variable] : [])))];
}

/** The finished prompt. A blank left empty keeps its `{name}`, so a gap is visible rather than silently missing. */
export function fillPrompt(body: string, values: Record<string, string>) {
  return splitPrompt(body)
    .map((s) => (s.variable && values[s.variable] ? values[s.variable] : s.text))
    .join("");
}
