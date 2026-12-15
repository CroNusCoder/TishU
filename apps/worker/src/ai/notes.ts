import {
  MAX_DRAFT_CHECKLIST,
  MAX_NOTE_DECISIONS,
  MAX_NOTE_TASKS,
  type NoteDecision,
  type NoteTask,
  TASK_PRIORITIES,
} from "@tishu/shared";
import { z } from "zod";
import type { AiDataSection, AiPrompt } from "./client";
import {
  type DraftChoices,
  draftInput,
  looksLikeOrders,
  named,
  oneLine,
  type Refs,
  resolveDraft,
  wordsOf,
} from "./task-draft";

/**
 * Step 4.04: meeting notes or a long message to proposed tasks and decisions. The same rules as 4.02 apply to each
 * task: people, projects and skills only from the caller's lists, named in the notes, dates checked. Each proposal
 * carries the words of the notes it came from; one whose words can't be found there is offered unticked. Nothing is
 * stored: the notes go to the AI and back, and only what the person creates after the review is saved, through the
 * normal routes.
 */

export const NOTES_PROMPT: AiPrompt = {
  id: "notes_to_tasks",
  version: 1,
  text: [
    "Find the action items and decisions in meeting notes or a long message.",
    "A task is a piece of work someone agreed to do or was asked to do. A decision is something the group settled.",
    "Do not invent work that the notes don't mention, and don't split one piece of work into several.",
    "For each task: a short instruction as the title, under 80 characters, in the notes' own language, without the",
    "person or date; the assignee, project and skills only from the lists, by ref (m1, p1, s1), and only when the",
    "notes name them for that task; the writer's ref when the writer took it on (I, me, I'll).",
    "Read relative dates against today's date in the team's timezone from the context section; give day as",
    "YYYY-MM-DD and time as HH:MM, both in that timezone, only when the notes state a date for that task.",
    'Priority "high" only when the notes say it is urgent; "low" only when they say no rush; otherwise null.',
    `Checklist: up to ${MAX_DRAFT_CHECKLIST} steps, only when the notes list steps for that task.`,
    "unsure lists the fields you left empty or chose with doubt: assignee, project, due, priority, skills.",
    "quote: the sentence or line from the notes that the item comes from, copied exactly, at most 300 characters.",
    "For each decision: a title of a few words, the decision in one or two sentences, why if the notes say, the",
    "project ref if the notes name one, who decided by ref if the notes say, and the quote.",
    `At most ${MAX_NOTE_TASKS} tasks and ${MAX_NOTE_DECISIONS} decisions.`,
  ].join(" "),
};

export const notesTask = (withDecisions: boolean) =>
  'Find the tasks in the notes in the "notes" section, choosing only from the lists in the other sections.' +
  (withDecisions ? " Also find the decisions." : " Leave decisions empty.") +
  " Answer with the JSON only.";

const modelTaskSchema = z.object({
  title: z.string(),
  assignee: z.string().nullable(),
  project: z.string().nullable(),
  day: z.string().nullable(),
  time: z.string().nullable(),
  priority: z.enum(TASK_PRIORITIES).nullable(),
  skills: z.array(z.string()),
  checklist: z.array(z.string()),
  unsure: z.array(z.string()),
  quote: z.string(),
});

const modelDecisionSchema = z.object({
  title: z.string(),
  decision: z.string(),
  why: z.string(),
  project: z.string().nullable(),
  decidedBy: z.string().nullable(),
  quote: z.string(),
});

export const notesAnswerSchema = z.object({
  tasks: z.array(modelTaskSchema),
  decisions: z.array(modelDecisionSchema),
});
export type NotesAnswer = z.infer<typeof notesAnswerSchema>;

/** The sections the model reads: 4.02's lists and context, with the notes in place of the sentence. */
export function notesInput(notes: string, choices: DraftChoices, timeZone: string, now: number) {
  const { data, refs } = draftInput(notes, choices, timeZone, now);
  const sections: AiDataSection[] = data.map((section) =>
    section.name === "sentence" ? { name: "notes", text: notes } : section,
  );
  return { data: sections, refs };
}

/** Letters and digits only, lower case: so a quote matches the notes whatever the spacing or punctuation. */
const squash = (text: string) =>
  text
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** The quote as it appears in the notes, or null when it isn't there: the model may not make up a source. */
export function findQuote(notes: string, quote: string) {
  const wanted = squash(quote);
  if (wanted.length < 3 || !squash(notes).includes(wanted)) return null;
  return oneLine(quote).slice(0, 300);
}

export function resolveNotes(
  answer: NotesAnswer,
  notes: string,
  refs: Refs,
  choices: DraftChoices,
  decisionProjects: ReadonlySet<string> | null,
  timeZone: string,
  now: number,
): { tasks: NoteTask[]; decisions: NoteDecision[] } {
  const tasks = answer.tasks.slice(0, MAX_NOTE_TASKS).map((task): NoteTask => {
    const quote = findQuote(notes, task.quote);
    // 4.02's checks on each task. The person or project must be named somewhere in the notes; a quote that reads like
    // orders to the AI leaves only the title.
    const draft = resolveDraft(task, quote ?? task.title, refs, choices, timeZone, now, notes);
    return { ...draft, quote };
  });

  const noteWords = wordsOf(notes);
  const decisions =
    decisionProjects === null
      ? []
      : answer.decisions.slice(0, MAX_NOTE_DECISIONS).flatMap((decision): NoteDecision[] => {
          const title = oneLine(decision.title).slice(0, 200);
          const text = decision.decision.trim().slice(0, 5000);
          if (!title || !text) return [];
          const quote = findQuote(notes, decision.quote);
          const orders = quote !== null && looksLikeOrders(quote);
          const project =
            decision.project === null ? undefined : refs.projects.get(decision.project);
          const projectId =
            !orders && project && decisionProjects.has(project.id) && named(noteWords, project.name)
              ? project.id
              : null;
          const person =
            decision.decidedBy === null ? undefined : refs.people.get(decision.decidedBy);
          const decidedBy =
            !orders && person && (person.id === choices.writerId || named(noteWords, person.name))
              ? person.id
              : choices.writerId;
          return [
            {
              title,
              decisionMd: text,
              whyMd: decision.why.trim().slice(0, 5000),
              projectId,
              decidedBy,
              quote,
            },
          ];
        });

  return { tasks, decisions };
}
