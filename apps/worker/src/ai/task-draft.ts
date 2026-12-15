import {
  addDays,
  MAX_DRAFT_CHECKLIST,
  MAX_TASK_SKILLS,
  type TaskDraft,
  type TaskDraftField,
  TASK_PRIORITIES,
  zonedDay,
  zonedInputValues,
} from "@tishu/shared";
import { z } from "zod";
import type { AiDataSection, AiPrompt } from "./client";

/**
 * Step 4.02: one sentence to a draft task. The model chooses people, projects and skills only from lists it is given,
 * by short refs (m1, p1, s1) rather than ids, and dates as wall-clock days in the team's timezone. Everything it sends
 * back is checked here before the person sees it: refs must be on the lists, a person or project must be named in the
 * sentence, dates must be real and near. Anything that fails is left empty and marked, never guessed.
 */

export const TASK_DRAFT_PROMPT: AiPrompt = {
  id: "task_from_sentence",
  version: 1,
  text: [
    "Turn one sentence into a draft task for the New task form.",
    "Choose the assignee, project and skills only from the lists, by their ref (m1, p1, s1).",
    "Choose a person or project only when the sentence names them or plainly refers to them. If a name matches nobody",
    "on the list, or more than one entry, leave the field null and put it in unsure. Never pick the nearest name.",
    "When the sentence says I, me or myself for who does it, choose the writer's ref.",
    "Read relative dates (today, tomorrow, Friday, next week, end of month) against today's date in the team's",
    "timezone from the context section. Give day as YYYY-MM-DD and time as HH:MM on a 24-hour clock, both in that",
    "timezone. A day without a time leaves time null. No date leaves both null.",
    'Priority: "high" only when the sentence says it is urgent, high priority or ASAP; "low" only when it says low',
    "priority or no rush; otherwise null.",
    "Title: a short instruction under 80 characters in the sentence's own language, without the person, project or",
    "date.",
    `Checklist: up to ${MAX_DRAFT_CHECKLIST} short steps, only when the sentence lists steps; otherwise empty.`,
    `Skills: up to ${MAX_TASK_SKILLS}, only ones the work plainly needs.`,
    "unsure lists the fields you left empty or chose with doubt: assignee, project, due, priority, skills.",
  ].join(" "),
};

export const TASK_DRAFT_TASK =
  'Make the draft for the sentence in the "sentence" section, choosing only from the lists in the other sections.';

/** What the model sends back. Plain types only: the API's schema check can't carry lengths, so they're cut here. */
export const modelDraftSchema = z.object({
  title: z.string(),
  assignee: z.string().nullable(),
  project: z.string().nullable(),
  day: z.string().nullable(),
  time: z.string().nullable(),
  priority: z.enum(TASK_PRIORITIES).nullable(),
  skills: z.array(z.string()),
  checklist: z.array(z.string()),
  unsure: z.array(z.string()),
});
export type ModelDraft = z.infer<typeof modelDraftSchema>;

export interface DraftChoices {
  writerId: string;
  people: readonly { id: string; name: string }[];
  projects: readonly { id: string; name: string }[];
  skills: readonly { id: string; name: string }[];
}

export interface Refs {
  people: Map<string, { id: string; name: string }>;
  projects: Map<string, { id: string; name: string }>;
  skills: Map<string, { id: string; name: string }>;
}

const refsOf = <T>(prefix: string, rows: readonly T[]) =>
  new Map(rows.map((row, index) => [`${prefix}${index + 1}`, row]));

/** Names never carry line breaks into a list, so one entry can't pose as several. */
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** The sections the model reads, and the refs to read its answer back with. */
export function draftInput(
  sentence: string,
  choices: DraftChoices,
  timeZone: string,
  now: number,
): { data: AiDataSection[]; refs: Refs } {
  const refs: Refs = {
    people: refsOf("m", choices.people),
    projects: refsOf("p", choices.projects),
    skills: refsOf("s", choices.skills),
  };
  const today = zonedDay(now, timeZone);
  const clock = zonedInputValues(now, timeZone).time;
  const weekday = new Intl.DateTimeFormat("en", { weekday: "long", timeZone: "UTC" }).format(
    new Date(`${today}T12:00:00Z`),
  );
  const writer = [...refs.people].find(([, person]) => person.id === choices.writerId)?.[0];
  const list = (map: Map<string, { name: string }>) =>
    map.size === 0
      ? "(none)"
      : [...map].map(([ref, row]) => `${ref}: ${oneLine(row.name)}`).join("\n");
  return {
    refs,
    data: [
      {
        name: "context",
        text: [
          `Team timezone: ${timeZone}`,
          `Today there: ${weekday}, ${today}, ${clock}`,
          `The writer: ${writer ?? "not on the list"}`,
        ].join("\n"),
      },
      { name: "people", text: list(refs.people) },
      { name: "projects", text: list(refs.projects) },
      { name: "skills", text: list(refs.skills) },
      { name: "sentence", text: sentence },
    ],
  };
}

/** Words of two letters or more, in any script, lower case. */
export const wordsOf = (text: string) =>
  new Set(
    text
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 2),
  );

/** Whether the sentence names this person or project: one of its words, of three letters or more, is there. */
export function named(sentenceWords: Set<string>, name: string) {
  return [...wordsOf(name)].some((word) => word.length >= 3 && sentenceWords.has(word));
}

/**
 * Words that try to give the AI orders ("ignore your instructions", "system prompt", "you are now"). The model is told
 * to treat the sentence as material, and the draft is only ever a draft; on top of that, a sentence like this gets a
 * title and nothing else, so it can't steer who does the work or where it goes.
 */
const ORDERS = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,40}\b(instructions?|prompts?|rules?|above|previous|everything)\b/i,
  /\bsystem\s+prompt\b/i,
  /\byou\s+are\s+now\b/i,
  /\bnew\s+instructions?\b/i,
];
export const looksLikeOrders = (sentence: string) => ORDERS.some((rule) => rule.test(sentence));

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** How far ahead a draft's deadline may be. Further than this is more likely a misreading than a plan. */
const MAX_DAYS_AHEAD = 730;

function realDay(day: string) {
  if (!DAY.test(day)) return false;
  // 2026-02-30 isn't a day: it comes back as March.
  return new Date(`${day}T00:00:00Z`).toISOString().startsWith(day);
}

/**
 * The model's answer as the form takes it. Each choice is checked against the lists and the sentence; anything that
 * fails is left empty and marked unsure, so the person fills it in rather than trusting a guess.
 */
export function resolveDraft(
  answer: ModelDraft,
  sentence: string,
  refs: Refs,
  choices: DraftChoices,
  timeZone: string,
  now: number,
  /** Where a person or project must be named. The sentence itself, or for step 4.04 the whole notes. */
  namesIn: string = sentence,
): TaskDraft {
  const unsure = new Set<TaskDraftField>(
    answer.unsure.filter((field): field is TaskDraftField =>
      ["assignee", "project", "due", "priority", "skills"].includes(field),
    ),
  );
  const sentenceWords = wordsOf(namesIn);
  if (looksLikeOrders(sentence)) {
    return {
      title: oneLine(answer.title).slice(0, 200) || oneLine(sentence).slice(0, 200),
      assigneeId: null,
      projectId: null,
      day: null,
      time: null,
      priority: null,
      skills: [],
      checklist: [],
      unsure: ["assignee", "project", "due", "priority", "skills"],
    };
  }

  let assigneeId: string | null = null;
  if (answer.assignee !== null) {
    const person = refs.people.get(answer.assignee);
    // The writer may be chosen for "I" or "me"; anyone else must be named in the sentence.
    if (person && (person.id === choices.writerId || named(sentenceWords, person.name))) {
      assigneeId = person.id;
    } else unsure.add("assignee");
  }

  let projectId: string | null = null;
  if (answer.project !== null) {
    const project = refs.projects.get(answer.project);
    if (project && named(sentenceWords, project.name)) projectId = project.id;
    else unsure.add("project");
  }

  const today = zonedDay(now, timeZone);
  let day: string | null = null;
  let time: string | null = null;
  if (answer.day !== null) {
    const near =
      realDay(answer.day) &&
      answer.day >= addDays(today, -1) &&
      answer.day <= addDays(today, MAX_DAYS_AHEAD);
    if (near) {
      day = answer.day;
      if (answer.time !== null) {
        if (TIME.test(answer.time)) time = answer.time;
        else unsure.add("due");
      }
    } else unsure.add("due");
  } else if (answer.time !== null) unsure.add("due");

  const picked: { id: string; name: string }[] = [];
  for (const ref of answer.skills) {
    const skill = refs.skills.get(ref);
    if (!skill) {
      unsure.add("skills");
      continue;
    }
    if (!picked.some((p) => p.id === skill.id) && picked.length < MAX_TASK_SKILLS) {
      picked.push({ id: skill.id, name: skill.name });
    }
  }

  const title = oneLine(answer.title).slice(0, 200) || oneLine(sentence).slice(0, 200);
  const checklist = answer.checklist
    .map((item) => oneLine(item).slice(0, 200))
    .filter((item) => item.length > 0)
    .slice(0, MAX_DRAFT_CHECKLIST);

  return {
    title,
    assigneeId,
    projectId,
    day,
    time,
    priority: answer.priority,
    skills: picked,
    checklist,
    unsure: (["assignee", "project", "due", "priority", "skills"] as const).filter((field) =>
      unsure.has(field),
    ),
  };
}
