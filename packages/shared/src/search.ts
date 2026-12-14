import { z } from "zod";
import { taskStatusSchema } from "./tasks";

export const searchQuerySchema = z.object({ q: z.string().trim().max(100) }).strict();

const MAX_TOKENS = 8;

/** The words in a search. Only letters and numbers survive, so nothing typed can act as FTS5 query syntax. */
export function searchTokens(query: string) {
  return (query.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).slice(0, MAX_TOKENS);
}

export type HighlightSegment = { text: string; match: boolean };

/** Splits text around where a word starts with a search term, so `mcq` marks the `MCQ` of `MCQs`. Text only, never markup. */
export function highlightMatches(text: string, tokens: string[]): HighlightSegment[] {
  if (tokens.length === 0) return text ? [{ text, match: false }] : [];
  const longestFirst = [...tokens].sort((a, b) => b.length - a.length);
  // Tokens hold only letters, numbers and marks, so none of them can act as regular expression syntax.
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(?:${longestFirst.join("|")})`, "giu");
  const segments: HighlightSegment[] = [];
  let from = 0;
  for (const found of text.matchAll(pattern)) {
    if (found.index > from) segments.push({ text: text.slice(from, found.index), match: false });
    segments.push({ text: found[0], match: true });
    from = found.index + found[0].length;
  }
  if (from < text.length) segments.push({ text: text.slice(from), match: false });
  return segments;
}

export const searchResponseSchema = z.object({
  tokens: z.array(z.string()),
  /** A task key such as KOV-42, typed on its own, for a task they can open: the screen goes straight there. */
  jump: z.object({ id: z.string(), key: z.string(), title: z.string() }).nullable(),
  tasks: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: taskStatusSchema,
      dueAt: z.number().nullable(),
      doneAt: z.number().nullable(),
      projectName: z.string(),
      assigneeName: z.string().nullable(),
    }),
  ),
  prompts: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      tag: z.string().nullable(),
      currentVersion: z.number(),
    }),
  ),
  guides: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      /** Null for a team guide. */
      projectName: z.string().nullable(),
    }),
  ),
  checkins: z.array(
    z.object({
      id: z.string(),
      memberName: z.string(),
      projectName: z.string(),
      text: z.string(),
      createdAt: z.number(),
    }),
  ),
  comments: z.array(
    z.object({
      id: z.string(),
      taskId: z.string(),
      taskTitle: z.string(),
      authorId: z.string(),
      authorName: z.string(),
      body: z.string(),
      createdAt: z.number(),
    }),
  ),
  files: z.array(
    z.object({
      id: z.string(),
      taskId: z.string(),
      taskTitle: z.string(),
      filename: z.string(),
      size: z.number(),
    }),
  ),
  /** Step 3.04. */
  decisions: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      /** Null for a decision about the whole team. */
      projectName: z.string().nullable(),
      decidedOn: z.string(),
      superseded: z.boolean(),
    }),
  ),
});
export type SearchResponse = z.infer<typeof searchResponseSchema>;
