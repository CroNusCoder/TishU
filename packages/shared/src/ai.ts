import { z } from "zod";
import { MAX_SUBMISSION_LINKS, SUBMISSION_NOTE_MAX, submissionLinkSchema } from "./review";
import { taskPrioritySchema } from "./tasks";

/**
 * Step 4.01: the AI layer's shared words. Every AI feature in phase 4 calls one function on the Worker
 * (`apps/worker/src/ai/client.ts`), which checks the deployment's and the team's switches and budgets first. The names
 * here are what the AI page shows and what a feature tells a person when it can't run.
 */

/** Every AI feature, one per step of phase 4. Usage is recorded under these names. */
export const AI_FEATURES = [
  "task_from_sentence",
  "explain",
  "translate",
  "notes_to_tasks",
  "pre_review",
  "ask_task",
  "risk_radar",
  "draft_update",
] as const;
export const aiFeatureSchema = z.enum(AI_FEATURES);
export type AiFeature = z.infer<typeof aiFeatureSchema>;

export const AI_FEATURE_LABELS: Record<AiFeature, string> = {
  task_from_sentence: "Tasks from a sentence",
  explain: "Explain simply",
  translate: "Translate",
  notes_to_tasks: "Notes to tasks",
  pre_review: "Pre-review",
  ask_task: "Ask on a task",
  risk_radar: "Risk radar",
  draft_update: "Drafted updates",
};

/**
 * Why an AI answer didn't come. The first three are known before a call and show on the AI status; the rest end one
 * call. None of them stops the action the person was doing: they can always carry on by hand.
 */
export const AI_UNAVAILABLE_REASONS = [
  "off",
  "team_off",
  "budget",
  "daily_limit",
  "timeout",
  "refused",
  "invalid_answer",
  "failed",
] as const;
export const aiUnavailableReasonSchema = z.enum(AI_UNAVAILABLE_REASONS);
export type AiUnavailableReason = z.infer<typeof aiUnavailableReasonSchema>;

/** What a person reads when an AI feature can't help. */
export const AI_UNAVAILABLE_MESSAGES: Record<AiUnavailableReason, string> = {
  off: "AI isn't available here.",
  team_off: "AI is off for this team. The owner can turn it on in Team › AI.",
  budget: "AI budget used for this month",
  daily_limit: "You've used this AI feature as often as it allows today. It's back tomorrow.",
  timeout: "The AI took too long to answer. Try again, or carry on without it.",
  refused: "The AI couldn't help with this one. Carry on without it.",
  invalid_answer:
    "The AI's answer didn't make sense, so it was left out. Try again, or carry on without it.",
  failed: "The AI couldn't be reached. Try again, or carry on without it.",
};

/** The body of an error reply from an AI feature: the usual error shape with the reason. */
export const aiErrorBodySchema = z.object({
  error: z.literal("ai_unavailable"),
  reason: aiUnavailableReasonSchema,
  message: z.string(),
});
export type AiErrorBody = z.infer<typeof aiErrorBodySchema>;

/** `GET /api/ai/status`, for every signed-in person: whether AI features can be offered right now. */
export const aiStatusResponseSchema = z.object({
  available: z.boolean(),
  reason: z.enum(["off", "team_off", "budget"]).nullable(),
  /** Step 4.03: the languages the team reads, offered by Translate. */
  languages: z.array(z.string()).default([]),
  /** Step 4.05: whether people may check their own work with a pre-review before handing it in. */
  preReviewOwn: z.boolean().default(false),
});
export type AiStatusResponse = z.infer<typeof aiStatusResponseSchema>;

/** Money is kept in millionths of a US dollar, so sums stay whole numbers. */
export const MICROS_PER_USD = 1_000_000;

export const usdFromMicros = (micros: number) => micros / MICROS_PER_USD;

/** "$0.42", "$12.00", or "<$0.01" for a cost too small to show in cents. */
export function formatUsd(micros: number) {
  if (micros > 0 && micros < 5_000) return "<$0.01";
  return `$${usdFromMicros(micros).toFixed(2)}`;
}

const usageRowSchema = z.object({
  calls: z.number().int(),
  inputTokens: z.number().int(),
  outputTokens: z.number().int(),
  costMicros: z.number().int(),
});

/** `GET /api/ai`, for owners and admins: this month's AI use and the team's switch and budget. */
export const aiOverviewResponseSchema = z.object({
  /** False when the deployment has AI turned off or has no API key, whatever the team's switch says. */
  deploymentReady: z.boolean(),
  teamEnabled: z.boolean(),
  /** The team's own budget, or null when it uses the deployment's default. */
  budgetMicros: z.number().int().nullable(),
  /** The budget in force: the team's own or the default. */
  effectiveBudgetMicros: z.number().int(),
  /** The most a team may set, which is also the default. */
  maxBudgetMicros: z.number().int(),
  spentMicros: z.number().int(),
  /** This month in the team's timezone, as UTC milliseconds. */
  month: z.object({ start: z.number().int(), end: z.number().int() }),
  byFeature: z.array(usageRowSchema.extend({ feature: z.string() })),
  byPerson: z.array(
    usageRowSchema.extend({ memberId: z.string().nullable(), name: z.string().nullable() }),
  ),
  /** Whether this person may change the switch and the budget. */
  canManage: z.boolean(),
  /** Step 4.03: the languages the team reads. */
  languages: z.array(z.string()),
  /** Step 4.05: people may see a pre-review of their own work before handing it in. */
  preReviewOwn: z.boolean(),
});
export type AiOverviewResponse = z.infer<typeof aiOverviewResponseSchema>;

/** Most a team's monthly budget field accepts, as a sanity bound. The deployment's own cap is usually far lower. */
export const AI_BUDGET_FIELD_MAX_USD = 10_000;

export const updateAiRequestSchema = z
  .object({
    enabled: z.boolean().optional(),
    /** US dollars, to the cent. Null goes back to the deployment's default. */
    monthlyBudgetUsd: z
      .number()
      .min(0)
      .max(AI_BUDGET_FIELD_MAX_USD)
      .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6, "Use whole cents")
      .nullable()
      .optional(),
    /** Step 4.03: the languages the team reads, offered by Translate. */
    languages: z.lazy(() => teamLanguagesSchema).optional(),
    /** Step 4.05: people may check their own work with a pre-review before handing it in. */
    preReviewOwn: z.boolean().optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");
export type UpdateAiRequest = z.infer<typeof updateAiRequestSchema>;

// Step 4.02: tasks from a sentence. The Worker turns one sentence into a draft that opens in the New task form; nothing
// is saved until the person saves the form, under the same permission checks as a task made by hand.

/** Longest sentence accepted. A few lines of speech fit; meeting notes go to step 4.04. */
export const MAX_TASK_SENTENCE = 500;
/** Checklist items a draft may bring. */
export const MAX_DRAFT_CHECKLIST = 8;

export const taskDraftRequestSchema = z
  .object({ sentence: z.string().trim().min(1).max(MAX_TASK_SENTENCE) })
  .strict();
export type TaskDraftRequest = z.infer<typeof taskDraftRequestSchema>;

/** Fields the AI left empty or wasn't sure of. The form marks them so the person looks before saving. */
export const TASK_DRAFT_FIELDS = ["assignee", "project", "due", "priority", "skills"] as const;
export const taskDraftFieldSchema = z.enum(TASK_DRAFT_FIELDS);
export type TaskDraftField = z.infer<typeof taskDraftFieldSchema>;

export const taskDraftSchema = z.object({
  title: z.string(),
  /** Only ever someone from the team's list; null when the sentence named nobody on it. */
  assigneeId: z.string().nullable(),
  projectId: z.string().nullable(),
  /** Wall-clock day and time in the team's timezone, as the form takes them. */
  day: z.string().nullable(),
  time: z.string().nullable(),
  priority: taskPrioritySchema.nullable(),
  /** From the team's list, with their names so the form can show them. */
  skills: z.array(z.object({ id: z.string(), name: z.string() })),
  checklist: z.array(z.string()),
  unsure: z.array(taskDraftFieldSchema),
});
export type TaskDraft = z.infer<typeof taskDraftSchema>;

export const taskDraftResponseSchema = z.object({ draft: taskDraftSchema });
export type TaskDraftResponse = z.infer<typeof taskDraftResponseSchema>;

// Step 4.03: explain simply, and translate. The original stays the source; the AI's version is shown beside it, one
// tap away, and is never saved over it. Code, commands, file names, links and task keys come back byte for byte.

/** Languages a team can choose to read. Codes are BCP 47; names are shown in English and in the language itself. */
export const LANGUAGES = [
  { code: "en", name: "English", native: "English" },
  { code: "hi", name: "Hindi", native: "हिन्दी" },
  { code: "bn", name: "Bengali", native: "বাংলা" },
  { code: "mr", name: "Marathi", native: "मराठी" },
  { code: "ta", name: "Tamil", native: "தமிழ்" },
  { code: "te", name: "Telugu", native: "తెలుగు" },
  { code: "kn", name: "Kannada", native: "ಕನ್ನಡ" },
  { code: "ml", name: "Malayalam", native: "മലയാളം" },
  { code: "gu", name: "Gujarati", native: "ગુજરાતી" },
  { code: "pa", name: "Punjabi", native: "ਪੰਜਾਬੀ" },
  { code: "or", name: "Odia", native: "ଓଡ଼ିଆ" },
  { code: "ur", name: "Urdu", native: "اردو" },
  { code: "es", name: "Spanish", native: "Español" },
  { code: "fr", name: "French", native: "Français" },
  { code: "de", name: "German", native: "Deutsch" },
  { code: "pt", name: "Portuguese", native: "Português" },
  { code: "ar", name: "Arabic", native: "العربية" },
  { code: "id", name: "Indonesian", native: "Bahasa Indonesia" },
  { code: "ja", name: "Japanese", native: "日本語" },
  { code: "zh", name: "Chinese (Simplified)", native: "简体中文" },
] as const;
export type LanguageCode = (typeof LANGUAGES)[number]["code"];
const LANGUAGE_CODES = LANGUAGES.map((language) => language.code) as [
  LanguageCode,
  ...LanguageCode[],
];
export const languageCodeSchema = z.enum(LANGUAGE_CODES);

/** The team's reading languages until the owner changes them: English and Hindi (the owner's team is in India). */
export const DEFAULT_TEAM_LANGUAGES: LanguageCode[] = ["en", "hi"];
export const MAX_TEAM_LANGUAGES = 10;
export const teamLanguagesSchema = z
  .array(languageCodeSchema)
  .min(1)
  .max(MAX_TEAM_LANGUAGES)
  .refine((codes) => new Set(codes).size === codes.length, "Each language once");

/** A stored list, mended: unknown codes and repeats dropped, the default when nothing is left. */
export function readTeamLanguages(value: unknown): LanguageCode[] {
  const codes = Array.isArray(value) ? value : [];
  const known = [
    ...new Set(codes.filter((code): code is LanguageCode => LANGUAGE_CODES.includes(code))),
  ];
  return known.length > 0 ? known.slice(0, MAX_TEAM_LANGUAGES) : [...DEFAULT_TEAM_LANGUAGES];
}

export const languageName = (code: string) =>
  LANGUAGES.find((language) => language.code === code)?.name ?? code;

/** "Hindi (हिन्दी)", or just the name when the two are the same. */
export function languageLabel(code: string) {
  const language = LANGUAGES.find((l) => l.code === code);
  if (!language) return code;
  return language.native === language.name
    ? language.name
    : `${language.name} (${language.native})`;
}

/** Longest source the AI is given, in characters. Longer guides are explained or translated a part at a time. */
export const MAX_AI_SOURCE = 24_000;

export const aiTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task"), id: z.string().min(1).max(40) }).strict(),
  z.object({ kind: z.literal("guide"), id: z.string().min(1).max(40) }).strict(),
]);
export type AiTarget = z.infer<typeof aiTargetSchema>;

export const explainRequestSchema = z.object({ target: aiTargetSchema }).strict();
export type ExplainRequest = z.infer<typeof explainRequestSchema>;

export const translateRequestSchema = z
  .object({ target: aiTargetSchema, language: languageCodeSchema })
  .strict();
export type TranslateRequest = z.infer<typeof translateRequestSchema>;

/** The AI's version, as markdown to render through the shared sanitiser. */
export const aiRewriteResponseSchema = z.object({
  markdown: z.string(),
  /** The language it's in: the chosen one for Translate, null for Explain (it keeps the original's language). */
  language: languageCodeSchema.nullable(),
  /** Served from the cache: nothing was spent. */
  cached: z.boolean(),
  /** The source was longer than the AI takes, so only its start was used. */
  cut: z.boolean(),
});
export type AiRewriteResponse = z.infer<typeof aiRewriteResponseSchema>;

// Step 4.04: notes to tasks. The notes go to the AI and back; nothing of them is stored.

export const MAX_NOTES = 20_000;
export const MAX_NOTE_TASKS = 30;
export const MAX_NOTE_DECISIONS = 10;

export const notesRequestSchema = z
  .object({ notes: z.string().trim().min(1).max(MAX_NOTES) })
  .strict();
export type NotesRequest = z.infer<typeof notesRequestSchema>;

/** A proposed task: a draft like 4.02's, with the words of the notes it came from (null when they couldn't be found). */
export const noteTaskSchema = taskDraftSchema.extend({ quote: z.string().nullable() });
export type NoteTask = z.infer<typeof noteTaskSchema>;

/** A proposed decision for the log (step 3.04). Recorded only through the normal route, after the review. */
export const noteDecisionSchema = z.object({
  title: z.string(),
  decisionMd: z.string(),
  whyMd: z.string(),
  projectId: z.string().nullable(),
  decidedBy: z.string(),
  quote: z.string().nullable(),
});
export type NoteDecision = z.infer<typeof noteDecisionSchema>;

export const notesResponseSchema = z.object({
  tasks: z.array(noteTaskSchema),
  decisions: z.array(noteDecisionSchema),
});
export type NotesResponse = z.infer<typeof notesResponseSchema>;

// Step 4.05: a pre-review of handed-in work, for the reviewer. Advice only: it has no verdict of its own on the work,
// never changes a task's status, and is shown only to whoever may review (or, when the team allows it, to the person
// handing in, before they send).

export const PRE_REVIEW_VERDICTS = ["addressed", "not_mentioned", "unclear"] as const;
export const preReviewVerdictSchema = z.enum(PRE_REVIEW_VERDICTS);
export type PreReviewVerdict = z.infer<typeof preReviewVerdictSchema>;
/** Most points checked: checklist items first, then the points of "what done looks like". */
export const MAX_PRE_REVIEW_POINTS = 30;
export const MAX_PRE_REVIEW_QUESTIONS = 5;

export const preReviewPointSchema = z.object({
  source: z.enum(["checklist", "done_example"]),
  point: z.string(),
  verdict: preReviewVerdictSchema,
  /** The words of the hand-in note the verdict relied on, found there; null when there are none. */
  evidence: z.string().nullable(),
});
export type PreReviewPoint = z.infer<typeof preReviewPointSchema>;

export const preReviewSchema = z.object({
  points: z.array(preReviewPointSchema),
  questions: z.array(z.string()),
});
export type PreReview = z.infer<typeof preReviewSchema>;

/** `POST /api/ai/pre-review`: the reviewer's pre-review of the latest hand-in, made once and kept. */
export const preReviewRequestSchema = z.object({ taskId: z.string().min(1).max(64) }).strict();
export const preReviewResponseSchema = z.object({
  preReview: preReviewSchema,
  /** Which hand-in it is about. */
  round: z.number().int(),
});
export type PreReviewResponse = z.infer<typeof preReviewResponseSchema>;

/** `POST /api/ai/pre-review/preview`: the person handing in checks their draft first. Nothing is kept. */
export const preReviewPreviewRequestSchema = z
  .object({
    taskId: z.string().min(1).max(64),
    note: z.string().trim().max(SUBMISSION_NOTE_MAX).default(""),
    links: z.array(submissionLinkSchema).max(MAX_SUBMISSION_LINKS).default([]),
  })
  .strict()
  .refine((body) => body.note.length > 0 || body.links.length > 0);
export type PreReviewPreviewRequest = z.input<typeof preReviewPreviewRequestSchema>;
export const preReviewPreviewResponseSchema = z.object({ preReview: preReviewSchema });
export type PreReviewPreviewResponse = z.infer<typeof preReviewPreviewResponseSchema>;

// Step 4.06: ask on a task. The answer comes only from the task, its checklist, its guides and its prompt; when they
// don't hold it, the answer says so and the person can ask the reviewer instead.

export const ASK_QUESTION_MAX = 500;
export const ANSWERED_FROM = ["guide", "task", "not_found"] as const;
export const answeredFromSchema = z.enum(ANSWERED_FROM);
export type AnsweredFrom = z.infer<typeof answeredFromSchema>;
/** Past questions shown on a task, newest first. */
export const MAX_TASK_QUESTIONS = 50;

export const askTaskRequestSchema = z
  .object({
    taskId: z.string().min(1).max(64),
    question: z.string().trim().min(1).max(ASK_QUESTION_MAX),
  })
  .strict();
export type AskTaskRequest = z.input<typeof askTaskRequestSchema>;

export const taskQuestionsQuerySchema = z.object({ taskId: z.string().min(1).max(64) });
export const guideGapsQuerySchema = z.object({ guideId: z.string().min(1).max(64) });

export const taskQuestionSchema = z.object({
  id: z.string(),
  memberId: z.string(),
  memberName: z.string(),
  question: z.string(),
  /** Null when the material didn't hold the answer. */
  answer: z.string().nullable(),
  answeredFrom: answeredFromSchema,
  /** The words of the guide or task the answer relied on, found there. */
  quote: z.string().nullable(),
  guideId: z.string().nullable(),
  guideTitle: z.string().nullable(),
  at: z.number(),
});
export type TaskQuestion = z.infer<typeof taskQuestionSchema>;

/** Who "Ask <name>" mentions: the task's reviewer, else whoever made it. Null when that's the asker. */
export const askWhoSchema = z.object({ id: z.string(), name: z.string() }).nullable();

export const askTaskResponseSchema = z.object({
  question: taskQuestionSchema,
  askWho: askWhoSchema,
});
export type AskTaskResponse = z.infer<typeof askTaskResponseSchema>;

export const taskQuestionsResponseSchema = z.object({
  questions: z.array(taskQuestionSchema),
  askWho: askWhoSchema,
});
export type TaskQuestionsResponse = z.infer<typeof taskQuestionsResponseSchema>;

/** A guide's questions with no answer, for whoever may fix the guide. Only those on tasks the viewer can see. */
export const guideGapSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  taskTitle: z.string(),
  memberName: z.string(),
  question: z.string(),
  at: z.number(),
});
export type GuideGap = z.infer<typeof guideGapSchema>;
export const guideGapsResponseSchema = z.object({ gaps: z.array(guideGapSchema) });
export type GuideGapsResponse = z.infer<typeof guideGapsResponseSchema>;
