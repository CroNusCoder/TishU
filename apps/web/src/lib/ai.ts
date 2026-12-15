import {
  aiStatusResponseSchema,
  askTaskResponseSchema,
  guideGapsResponseSchema,
  taskQuestionsResponseSchema,
  preReviewPreviewResponseSchema,
  preReviewResponseSchema,
  queryKeys,
  type TaskDraft,
  type TaskDraftField,
  taskDraftResponseSchema,
  type TaskPriority,
} from "@tishu/shared";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { PickedSkill } from "@/lib/skills";

/** Whether AI features can be offered (step 4.01). Each AI button asks this, so it's shared and kept a minute. */
export const aiStatusQuery = queryOptions({
  queryKey: queryKeys.aiStatus,
  staleTime: 60_000,
  queryFn: () => api.get(aiStatusResponseSchema, "/api/ai/status"),
});

/** True only once the server has said AI is available: buttons stay hidden while it's unknown. */
export function useAiAvailable(enabled = true) {
  return useQuery({ ...aiStatusQuery, enabled }).data?.available === true;
}

/** Step 4.02: a draft task from one sentence. Nothing is saved; the draft fills the New task form. */
export const fetchTaskDraft = async (sentence: string) =>
  (await api.post(taskDraftResponseSchema, "/api/ai/task-draft", { sentence })).draft;

/** Step 4.05: the reviewer's pre-review of the latest hand-in. Made once per hand-in on the server and kept. */
export const fetchPreReview = (taskId: string) =>
  api.post(preReviewResponseSchema, "/api/ai/pre-review", { taskId });

/** Step 4.05: the person handing in checks their draft first, when the team allows it. Nothing is kept. */
export const fetchPreReviewPreview = async (body: {
  taskId: string;
  note: string;
  links: string[];
}) =>
  (await api.post(preReviewPreviewResponseSchema, "/api/ai/pre-review/preview", body)).preReview;

/** What a draft changes in the New task form. `undefined` leaves a field as it was. */
export interface DraftChanges {
  title: string;
  assigneeId: string | null | undefined;
  projectId: string | undefined;
  day: string;
  time: string | undefined;
  priority: TaskPriority | undefined;
  skills: PickedSkill[] | undefined;
  checklist: string[];
  unsure: Set<TaskDraftField>;
}

/**
 * The form's view of a draft. A field the sentence didn't mention keeps its default (the writer as assignee, the
 * first project, normal priority); one the AI wasn't sure of is cleared and marked, so it's chosen by hand.
 */
export function draftChanges(draft: TaskDraft): DraftChanges {
  const unsure = new Set(draft.unsure);
  return {
    title: draft.title,
    assigneeId: draft.assigneeId ?? (unsure.has("assignee") ? null : undefined),
    projectId: draft.projectId ?? undefined,
    day: draft.day ?? "",
    time: draft.day ? (draft.time ?? undefined) : undefined,
    priority: draft.priority ?? undefined,
    skills: draft.skills.length > 0 ? draft.skills : undefined,
    checklist: draft.checklist,
    unsure,
  };
}

/** The parts of the browser's speech recognition this uses. Chrome and Safari have it under a prefix. */
export interface SpeechRecognizer {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
}
type SpeechRecognizerClass = new () => SpeechRecognizer;

/**
 * The browser's own speech recognition, or null where there is none. The browser turns speech into text; TishU only
 * ever gets the text the person then sends.
 */
export function speechRecognizer(scope: object = globalThis): SpeechRecognizerClass | null {
  const found = scope as {
    SpeechRecognition?: SpeechRecognizerClass;
    webkitSpeechRecognition?: SpeechRecognizerClass;
  };
  return found.SpeechRecognition ?? found.webkitSpeechRecognition ?? null;
}

/** All the words heard so far, joined. */
export const transcriptOf = (results: ArrayLike<ArrayLike<{ transcript: string }>>) =>
  Array.from(results, (result) => result[0]?.transcript ?? "")
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** Step 4.06: a question about a task, answered only from the task and its guides, and kept on the task. */
export const askTask = (taskId: string, question: string) =>
  api.post(askTaskResponseSchema, "/api/ai/ask", { taskId, question });

/** Step 4.06: the questions asked on a task, newest first, and who "Ask <name>" would mention. */
export const fetchTaskQuestions = (taskId: string) =>
  api.get(taskQuestionsResponseSchema, `/api/ai/questions?taskId=${encodeURIComponent(taskId)}`);

/** Step 4.06: the questions a guide couldn't answer, for the people who keep guides. */
export const fetchGuideGaps = async (guideId: string) =>
  (
    await api.get(
      guideGapsResponseSchema,
      `/api/ai/guide-gaps?guideId=${encodeURIComponent(guideId)}`,
    )
  ).gaps;

/** The comment that asks a person: their name as a mention, then the question. */
export const askCommentText = (name: string, question: string) => `@${name} ${question}`;
