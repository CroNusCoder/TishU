import { z } from "zod";
import { isIsoDay } from "./dates";
import { idSchema } from "./members";

/**
 * Step 4.08: drafted updates. A weekly review's summary and a monthly update for the team, a mentor or investors. The
 * facts come from queries; the AI only writes the words around them. Every number in a draft must appear in the
 * facts, and each one is shown beside the fact it came from, so the owner can check it before anything is sent.
 */

/** A calendar month on the team's clock, like 2026-11. */
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Use a month like 2026-11");

export const UPDATE_AUDIENCES = ["team", "mentor", "investor"] as const;
export const updateAudienceSchema = z.enum(UPDATE_AUDIENCES);
export type UpdateAudience = z.infer<typeof updateAudienceSchema>;
export const UPDATE_AUDIENCE_LABELS: Record<UpdateAudience, string> = {
  team: "The team",
  mentor: "A mentor",
  investor: "Investors",
};

/** Where a fact can be checked in the app. */
export const factSourceSchema = z.object({
  /** What the link opens, in words: "Shipped", "Goals", a task's key. */
  label: z.string(),
  /** An in-app path, like /goals or /tasks/01H…. Never another site. */
  path: z.string().regex(/^\/(?!\/)[A-Za-z0-9/_-]*$/),
});

/** One fact a draft may use. Its number, when it has one, is the value; the label says what it counts. */
export const updateFactSchema = z.object({
  id: z.string().regex(/^f\d+$/),
  label: z.string(),
  value: z.number().nullable(),
  source: factSourceSchema,
});
export type UpdateFact = z.infer<typeof updateFactSchema>;

/** A number found in a draft and the facts that hold it. */
export const tracedNumberSchema = z.object({
  text: z.string(),
  factIds: z.array(z.string()).min(1),
});
export type TracedNumber = z.infer<typeof tracedNumberSchema>;

export const draftSectionSchema = z.object({
  key: z.string(),
  heading: z.string(),
  text: z.string(),
  numbers: z.array(tracedNumberSchema),
  /** Sentences left out because they held a number that isn't in the facts. */
  dropped: z.number().int().min(0),
});
export type DraftSection = z.infer<typeof draftSectionSchema>;

/** The monthly update's fixed outline. */
export const MONTHLY_SECTIONS = [
  { key: "highlights", heading: "Highlights" },
  { key: "goals", heading: "Progress on goals" },
  { key: "slipped", heading: "What slipped and why" },
  { key: "next", heading: "What is next" },
  { key: "asks", heading: "Asks" },
] as const;
export type MonthlySectionKey = (typeof MONTHLY_SECTIONS)[number]["key"];

/** A weekly review's three paragraphs. */
export const WEEKLY_SECTIONS = [
  { key: "shipped", heading: "Shipped" },
  { key: "slipped", heading: "Slipped" },
  { key: "next", heading: "Next" },
] as const;

export const reviewSummaryRequestSchema = z.object({ reviewId: idSchema }).strict();
export type ReviewSummaryRequest = z.infer<typeof reviewSummaryRequestSchema>;
export const reviewSummaryResponseSchema = z.object({
  sections: z.array(draftSectionSchema),
  facts: z.array(updateFactSchema),
});
export type ReviewSummaryResponse = z.infer<typeof reviewSummaryResponseSchema>;

export const monthlyFactsQuerySchema = z.object({ month: monthSchema }).strict();
export const monthlyFactsResponseSchema = z.object({
  month: monthSchema,
  facts: z.array(updateFactSchema),
});
export type MonthlyFactsResponse = z.infer<typeof monthlyFactsResponseSchema>;

export const draftMonthlyUpdateRequestSchema = z
  .object({ month: monthSchema, audience: updateAudienceSchema })
  .strict();
export type DraftMonthlyUpdateRequest = z.infer<typeof draftMonthlyUpdateRequestSchema>;
export const draftMonthlyUpdateResponseSchema = z.object({
  month: monthSchema,
  audience: updateAudienceSchema,
  sections: z.array(draftSectionSchema),
  facts: z.array(updateFactSchema),
});
export type DraftMonthlyUpdateResponse = z.infer<typeof draftMonthlyUpdateResponseSchema>;

export const UPDATE_BODY_MAX = 20_000;
export const updateBodySchema = z.string().trim().max(UPDATE_BODY_MAX);

export const createUpdateRequestSchema = z
  .object({ month: monthSchema, audience: updateAudienceSchema, bodyMd: updateBodySchema })
  .strict();
export type CreateUpdateRequest = z.infer<typeof createUpdateRequestSchema>;
export const saveUpdateRequestSchema = z.object({ bodyMd: updateBodySchema }).strict();
export type SaveUpdateRequest = z.infer<typeof saveUpdateRequestSchema>;

export const updateSummarySchema = z.object({
  id: z.string(),
  month: monthSchema,
  audience: updateAudienceSchema,
  updatedAt: z.number(),
  updatedBy: z.string().nullable(),
});
export type UpdateSummary = z.infer<typeof updateSummarySchema>;
export const updatesResponseSchema = z.object({ updates: z.array(updateSummarySchema) });
export type UpdatesResponse = z.infer<typeof updatesResponseSchema>;
export const updateDetailSchema = updateSummarySchema.extend({
  bodyMd: z.string(),
  /** The facts as they stood when it was first saved, so a later reader can still check its numbers. */
  facts: z.array(updateFactSchema),
});
export type UpdateDetail = z.infer<typeof updateDetailSchema>;

export { idSchema as updateIdSchema };

// ---- Numbers ----

/**
 * Numbers as people write them: 12, 1,200, 3.5, 75%. A digit glued to letters ("Q4", "v2", "2nd") still counts, so
 * nothing slips past by being written next to a word.
 */
const NUMBER = /\d+(?:,\d{3})*(?:\.\d+)?/g;

/** The numbers in a piece of text, as written. */
export function numbersIn(text: string) {
  return text.match(NUMBER) ?? [];
}

const valueOf = (token: string) => Number(token.replace(/,/g, ""));

/** The facts that hold this number, as their value or anywhere in their label. */
function factsHolding(token: string, facts: readonly UpdateFact[]) {
  const value = valueOf(token);
  return facts
    .filter(
      (fact) =>
        fact.value === value || numbersIn(fact.label).some((inLabel) => valueOf(inLabel) === value),
    )
    .map((fact) => fact.id);
}

/** Sentences, keeping list items and line breaks as they were. */
function sentences(line: string) {
  return line.split(/(?<=[.!?])\s+(?=\S)/);
}

/**
 * The draft with every sentence that holds a number not in the facts taken out, and each number that stays traced to
 * the facts it came from. A dropped sentence is counted so the screen can say something was left out.
 */
export function traceNumbers(text: string, facts: readonly UpdateFact[]) {
  const numbers: TracedNumber[] = [];
  let dropped = 0;
  const kept: string[] = [];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    // A list marker belongs to the line, not its first sentence.
    const marker = /^\s*(?:[-*+]|\d+\.)\s+/.exec(line)?.[0] ?? "";
    const left = sentences(line.slice(marker.length)).filter((sentence) => {
      const traced = numbersIn(sentence).map((token) => ({
        text: token,
        factIds: factsHolding(token, facts),
      }));
      if (traced.some((number) => number.factIds.length === 0)) {
        dropped += 1;
        return false;
      }
      for (const number of traced) {
        if (!numbers.some((seen) => seen.text === number.text)) numbers.push(number);
      }
      return true;
    });
    // A line that lost every sentence goes; a blank line stays as a paragraph break.
    if (line.trim() === "" || left.length > 0) kept.push(marker + left.join(" "));
  }
  const cleaned = kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text: cleaned, numbers, dropped };
}

/** True when every number in the text appears in the facts. */
export function allNumbersInFacts(text: string, facts: readonly UpdateFact[]) {
  return numbersIn(text).every((token) => factsHolding(token, facts).length > 0);
}

/** The numbers in the text that no fact holds, each once, for the editor to point out after a hand edit. */
export function numbersNotInFacts(text: string, facts: readonly UpdateFact[]) {
  return [...new Set(numbersIn(text))].filter((token) => factsHolding(token, facts).length === 0);
}

// ---- Output ----

/** The draft's sections as markdown, one heading each. Empty sections are left out. */
export function sectionsToMarkdown(sections: readonly Pick<DraftSection, "heading" | "text">[]) {
  return sections
    .filter((section) => section.text.trim() !== "")
    .map((section) => `## ${section.heading}\n\n${section.text.trim()}`)
    .join("\n\n");
}

/** The monthly outline with nothing written yet, for starting an update by hand. */
export function updateOutline() {
  return MONTHLY_SECTIONS.map((section) => `## ${section.heading}\n\n`).join("\n");
}

/** A weekly review's paragraphs as notes: a bold lead-in each, so they read as prose. */
export function sectionsToNotes(sections: readonly Pick<DraftSection, "heading" | "text">[]) {
  return sections
    .filter((section) => section.text.trim() !== "")
    .map((section) => `**${section.heading}.** ${section.text.trim()}`)
    .join("\n\n");
}

/**
 * Markdown as plain text, for pasting into a mail or a chat that won't render it: headings become lines of their own,
 * emphasis and code marks go, links keep their words and put the address in brackets.
 */
export function markdownToPlainText(markdown: string) {
  return markdown
    .replace(/\r\n?/g, "\n")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^*\w])[*_]([^*_\n]+)[*_](?=[^*\w]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "• ")
    .replace(/^>\s?/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** "November 2026", from 2026-11. */
export function formatMonth(month: string) {
  const [year, number] = month.split("-").map(Number);
  return new Date(Date.UTC(year ?? 1970, (number ?? 1) - 1, 15)).toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** The month a day falls in. */
export function monthOfDay(day: string) {
  if (!isIsoDay(day)) throw new Error("Not a day");
  return day.slice(0, 7);
}

/** The month `count` months after `month` (or before, when negative). */
export function addMonths(month: string, count: number) {
  const [year, number] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year ?? 1970, (number ?? 1) - 1 + count, 1));
  return date.toISOString().slice(0, 7);
}

/** The first and last day of a month, as calendar days. */
export function monthDays(month: string) {
  const first = `${month}-01`;
  const last = new Date(Date.UTC(...(month.split("-").map(Number) as [number, number]), 0))
    .toISOString()
    .slice(0, 10);
  return { first, last };
}

/** A file name for the markdown download, like tishu-update-2026-11-investor.md. */
export function updateFileName(month: string, audience: UpdateAudience) {
  return `tishu-update-${month}-${audience}.md`;
}

/** This month and the ones before it, newest first: the months an update can be written for. */
export function recentMonths(month: string, count = 12) {
  return Array.from({ length: count }, (_, index) => addMonths(month, -index));
}
