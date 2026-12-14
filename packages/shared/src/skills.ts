import { z } from "zod";
import { idSchema } from "./members";

// Skill map (step 2.10). A team keeps one list of skill names; tasks and template steps carry up to five of them. A
// person's record is counted from their finished tasks, so nothing is typed in by hand and nothing goes stale.

export const MAX_TASK_SKILLS = 5;
export const MAX_SKILL_NAME = 40;
/** A ceiling on one team's list, so a script can't fill it with names. Far above what a small team uses. */
export const MAX_TEAM_SKILLS = 300;
/** The top skills shown for each person on the Team screen. */
export const TOP_SKILLS = 3;
/** Assignee suggestions in New task. */
export const MAX_SUGGESTIONS = 3;

/** One space between words, no spaces at the ends: "React  Native " and "React Native" are one skill. */
export const tidySkillName = (name: string) => name.trim().replace(/\s+/g, " ");
/** The key two names are compared on: "react native" and "React Native" are one skill. */
export const skillNameKey = (name: string) => tidySkillName(name).toLocaleLowerCase("en");

export const skillNameSchema = z
  .string()
  .transform(tidySkillName)
  .pipe(
    z
      .string()
      .min(1, "Give the skill a name")
      .max(MAX_SKILL_NAME, `Skill names can be up to ${MAX_SKILL_NAME} characters`),
  );

/** A skill picked from the list, or a new one typed in. A new name that matches one on the list becomes that one. */
export const skillRefSchema = z.union([
  z.object({ id: idSchema }).strict(),
  z.object({ name: skillNameSchema }).strict(),
]);
export type SkillRef = z.input<typeof skillRefSchema>;

export const skillRefsSchema = z
  .array(skillRefSchema)
  .max(MAX_TASK_SKILLS, `Pick up to ${MAX_TASK_SKILLS} skills`);

export const skillSchema = z.object({ id: z.string(), name: z.string() });
export type Skill = z.infer<typeof skillSchema>;

export const skillsResponseSchema = z.object({
  skills: z.array(skillSchema.extend({ tasks: z.number() })),
});
export type SkillsResponse = z.infer<typeof skillsResponseSchema>;

export const setTaskSkillsRequestSchema = z.object({ skills: skillRefsSchema }).strict();
export type SetTaskSkillsRequest = z.input<typeof setTaskSkillsRequestSchema>;
export const setTaskSkillsResponseSchema = z.object({ skills: z.array(skillSchema) });

/**
 * One line of a person's record: finished tasks with this skill, and how many were accepted on the first round.
 * `approved` and `firstTime` are null where the viewer may only see which skills are top, not the counts.
 */
export const skillCountSchema = z.object({
  skillId: z.string(),
  name: z.string(),
  approved: z.number().nullable(),
  firstTime: z.number().nullable(),
});
export type SkillCount = z.infer<typeof skillCountSchema>;

export const skillMapResponseSchema = z.object({
  people: z.array(
    z.object({
      memberId: z.string(),
      name: z.string(),
      /** Their top skills, most finished tasks first. */
      top: z.array(skillCountSchema),
      /** Whether the counts above are shown to this viewer. */
      counts: z.boolean(),
    }),
  ),
  /** People × skills, for owners, admins and leads; null for everyone else. Only cells with a finished task. */
  grid: z
    .object({
      skills: z.array(skillSchema),
      cells: z.array(
        z.object({
          memberId: z.string(),
          skillId: z.string(),
          approved: z.number(),
          firstTime: z.number(),
        }),
      ),
    })
    .nullable(),
});
export type SkillMapResponse = z.infer<typeof skillMapResponseSchema>;

/** One person's whole record, for the person themselves and for owners, admins and leads. */
export const skillRecordResponseSchema = z.object({
  memberId: z.string(),
  skills: z.array(skillCountSchema),
  counts: z.boolean(),
});
export type SkillRecordResponse = z.infer<typeof skillRecordResponseSchema>;

const idListSchema = z
  .string()
  .transform((value) => value.split(",").filter(Boolean))
  .pipe(z.array(idSchema).min(1).max(MAX_TASK_SKILLS));

export const suggestAssigneesQuerySchema = z
  .object({
    projectId: idSchema,
    skillIds: idListSchema,
    /** The task's due time, so someone away that day is marked too. */
    dueAt: z.coerce.number().int().positive().optional(),
  })
  .strict();

export const assigneeSuggestionSchema = z.object({
  memberId: z.string(),
  name: z.string(),
  /** Finished tasks in the chosen skills. Null where the viewer may not see counts. */
  approved: z.number().nullable(),
  openTasks: z.number().nullable(),
  /** Away today or on the due day (step 2.08). */
  away: z.boolean(),
});
export type AssigneeSuggestion = z.infer<typeof assigneeSuggestionSchema>;
export const suggestAssigneesResponseSchema = z.object({
  suggestions: z.array(assigneeSuggestionSchema),
});
export type SuggestAssigneesResponse = z.infer<typeof suggestAssigneesResponseSchema>;

export interface SuggestionCandidate {
  memberId: string;
  name: string;
  approved: number;
  openTasks: number;
}

/**
 * The ranking for assignee suggestions: most finished tasks in the chosen skills, then fewer open tasks, then name
 * so the order is stable. People with no finished task in those skills aren't suggested: the suggestion is about
 * experience, and anyone can still be picked by hand.
 */
export function rankSuggestions<T extends SuggestionCandidate>(
  candidates: readonly T[],
  limit = MAX_SUGGESTIONS,
): T[] {
  return candidates
    .filter((candidate) => candidate.approved > 0)
    .toSorted(
      (a, b) =>
        b.approved - a.approved ||
        a.openTasks - b.openTasks ||
        a.name.localeCompare(b.name, "en") ||
        a.memberId.localeCompare(b.memberId),
    )
    .slice(0, limit);
}

/** A person's skills, most finished tasks first, then most first-time, then name. */
export function sortSkillCounts<T extends { approved: number; firstTime: number; name: string }>(
  rows: readonly T[],
): T[] {
  return rows.toSorted(
    (a, b) =>
      b.approved - a.approved || b.firstTime - a.firstTime || a.name.localeCompare(b.name, "en"),
  );
}
