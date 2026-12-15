import {
  type AiOverviewResponse,
  type AiRewriteResponse,
  type AiStatusResponse,
  type AiTarget,
  explainRequestSchema,
  type NotesResponse,
  askTaskRequestSchema,
  type AskTaskResponse,
  guideGapsQuerySchema,
  type GuideGapsResponse,
  MAX_TASK_QUESTIONS,
  type TaskQuestion,
  taskQuestionsQuerySchema,
  type TaskQuestionsResponse,
  type PreReview,
  type PreReviewResponse,
  preReviewPreviewRequestSchema,
  type PreReviewPreviewResponse,
  preReviewRequestSchema,
  preReviewSchema,
  notesRequestSchema,
  type LanguageCode,
  readTeamLanguages,
  translateRequestSchema,
  MICROS_PER_USD,
  type TaskDraftResponse,
  taskDraftRequestSchema,
  thisMonthIn,
  updateAiRequestSchema,
  riskAdviceRequestSchema,
  type RiskAdviceResponse,
  zonedDay,
  reviewSummaryRequestSchema,
  type ReviewSummaryResponse,
  draftMonthlyUpdateRequestSchema,
  type DraftMonthlyUpdateResponse,
} from "@tishu/shared";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, sum, count } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { type AiPrompt, aiBlockedReason, aiUnavailableError, askAi } from "../ai/client";
import {
  EXPLAIN_PROMPT,
  EXPLAIN_TASK,
  fitSource,
  guideSource,
  protect,
  restore,
  rewriteAnswerSchema,
  rewriteHash,
  taskSource,
  TRANSLATE_PROMPT,
  translateTask,
} from "../ai/rewrite";
import {
  type DraftChoices,
  draftInput,
  modelDraftSchema,
  resolveDraft,
  TASK_DRAFT_PROMPT,
  TASK_DRAFT_TASK,
} from "../ai/task-draft";
import { ASK_PROMPT, ASK_TASK, askAnswerSchema, askInput, resolveAsk } from "../ai/ask";
import {
  PRE_REVIEW_PROMPT,
  PRE_REVIEW_TASK,
  type HandIn,
  pointsOf,
  preReviewAnswerSchema,
  preReviewInput,
  resolvePreReview,
} from "../ai/pre-review";
import { NOTES_PROMPT, notesAnswerSchema, notesInput, notesTask, resolveNotes } from "../ai/notes";
import { aiConfig, defaultBudgetMicros, teamBudgetMicros } from "../ai/config";
import { planAiCapMicros } from "../lib/plans";
import { actorFor, allowed, requireCan } from "../auth/permissions";
import { getDb } from "../db/client";
import {
  aiCache,
  aiPreReviews,
  aiUsage,
  attachments,
  auditLog,
  checklistItems,
  guides as guidesTable,
  members,
  projects,
  promptVersions,
  taskQuestionGuides,
  taskQuestions,
  tasks as tasksTable,
  skills,
  submissions,
  teams,
} from "../db/schema";
import { apiError, parseJson, parseQuery } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";
import type { Db } from "../db/client";
import { findReadableGuide } from "./guides";
import { resolveTaskGuides } from "../lib/guides";
import { mayReview, maySubmit } from "../lib/review";
import { findVisibleTask } from "./tasks";
import { riskProjectIds } from "./risk";
import { riskRadar } from "../lib/risk";
import {
  RISK_ADVICE_PROMPT,
  RISK_ADVICE_TASK,
  resolveRiskAdvice,
  riskAdviceAnswerSchema,
  riskAdviceInput,
} from "../ai/risk-advice";
import {
  factsInput,
  monthlyUpdateAnswerSchema,
  monthlyUpdatePrompt,
  monthlyUpdateTask,
  resolveMonthlyUpdate,
  resolveReviewSummary,
  REVIEW_SUMMARY_PROMPT,
  REVIEW_SUMMARY_TASK,
  reviewSummaryAnswerSchema,
} from "../ai/updates";
import { monthFacts, reviewDraftFacts } from "../lib/updates";
import { detailFor, findReview } from "./weekly-reviews";

/** Step 4.01: the team's AI switch, budget and this month's use. */
export const ai = new Hono<AppEnv>();

/** Whether the app should offer AI features right now. Asked by every screen that has one. */
ai.get("/status", async (c) => {
  const auth = c.var.auth;
  if (!(await allowed(auth, "use_ai"))) {
    return c.json<AiStatusResponse>({
      available: false,
      reason: "off",
      languages: [],
      preReviewOwn: false,
    });
  }
  const reason = await aiBlockedReason(
    getDb(c.env),
    aiConfig(c.env),
    { memberId: auth.member.id, team: auth.team },
    null,
    Date.now(),
  );
  return c.json<AiStatusResponse>({
    available: reason === null,
    reason: reason === "daily_limit" ? null : reason,
    languages: readTeamLanguages(auth.team.aiLanguages),
    preReviewOwn: auth.team.aiPreReviewOwn,
  });
});

ai.get("/", requireCan("see_ai_usage"), async (c) => {
  const auth = c.var.auth;
  const current = auth.team;
  const db = getDb(c.env);
  const config = aiConfig(c.env);
  const month = thisMonthIn(current.timezone, Date.now());
  const inMonth = and(
    eq(aiUsage.teamId, current.id),
    gte(aiUsage.at, month.start),
    lte(aiUsage.at, month.end),
  );
  const totals = {
    calls: count().as("calls"),
    inputTokens: sum(aiUsage.inputTokens).mapWith(Number).as("input_tokens"),
    outputTokens: sum(aiUsage.outputTokens).mapWith(Number).as("output_tokens"),
    costMicros: sum(aiUsage.estimatedCost).mapWith(Number).as("cost_micros"),
  };

  const byFeature = await db
    .select({ feature: aiUsage.feature, ...totals })
    .from(aiUsage)
    .where(inMonth)
    .groupBy(aiUsage.feature)
    .orderBy(desc(sql`cost_micros`), aiUsage.feature);
  const byPerson = await db
    .select({ memberId: aiUsage.memberId, name: members.name, ...totals })
    .from(aiUsage)
    .leftJoin(members, and(eq(members.id, aiUsage.memberId), eq(members.teamId, current.id)))
    .where(inMonth)
    .groupBy(aiUsage.memberId, members.name)
    .orderBy(desc(sql`cost_micros`), members.name);

  // Step 5.04: the most this team can spend is the deployment's default or its plan's cap, whichever is lower.
  const maxBudget = Math.min(
    config?.teamMonthlyBudgetMicros ?? defaultBudgetMicros(c.env),
    planAiCapMicros(current, Date.now()),
  );
  const zero = (n: number | null) => n ?? 0;
  return c.json<AiOverviewResponse>({
    deploymentReady: config !== null,
    teamEnabled: current.aiEnabled,
    budgetMicros: current.aiMonthlyBudgetMicros,
    effectiveBudgetMicros: teamBudgetMicros(
      { teamMonthlyBudgetMicros: maxBudget },
      current.aiMonthlyBudgetMicros,
    ),
    maxBudgetMicros: maxBudget,
    spentMicros: byFeature.reduce((total, row) => total + zero(row.costMicros), 0),
    month,
    byFeature: byFeature.map((row) => ({
      feature: row.feature,
      calls: row.calls,
      inputTokens: zero(row.inputTokens),
      outputTokens: zero(row.outputTokens),
      costMicros: zero(row.costMicros),
    })),
    byPerson: byPerson.map((row) => ({
      memberId: row.memberId,
      name: row.name,
      calls: row.calls,
      inputTokens: zero(row.inputTokens),
      outputTokens: zero(row.outputTokens),
      costMicros: zero(row.costMicros),
    })),
    canManage: await allowed(auth, "manage_ai"),
    languages: readTeamLanguages(current.aiLanguages),
    preReviewOwn: current.aiPreReviewOwn,
  });
});

/** The owner's switch and budget. A budget above the deployment's default is refused, not quietly lowered. */
ai.patch("/", requireCan("manage_ai"), async (c) => {
  const { member, team: current } = c.var.auth;
  const body = await parseJson(c, updateAiRequestSchema);
  const max = aiConfig(c.env)?.teamMonthlyBudgetMicros ?? defaultBudgetMicros(c.env);
  const budgetMicros =
    body.monthlyBudgetUsd === undefined || body.monthlyBudgetUsd === null
      ? body.monthlyBudgetUsd
      : Math.round(body.monthlyBudgetUsd * MICROS_PER_USD);
  if (typeof budgetMicros === "number" && budgetMicros > max)
    throw apiError(400, "ai_budget_too_high");
  // Step 5.04: within the deployment's default, but more than the plan gives.
  if (typeof budgetMicros === "number" && budgetMicros > planAiCapMicros(current, Date.now()))
    throw apiError(409, "plan_limit_ai");

  const db = getDb(c.env);
  const now = Date.now();
  await db.batch([
    db
      .update(teams)
      .set({
        ...(body.enabled === undefined ? {} : { aiEnabled: body.enabled }),
        ...(budgetMicros === undefined ? {} : { aiMonthlyBudgetMicros: budgetMicros }),
        ...(body.languages === undefined ? {} : { aiLanguages: body.languages }),
        ...(body.preReviewOwn === undefined ? {} : { aiPreReviewOwn: body.preReviewOwn }),
        changedAt: now,
      })
      .where(eq(teams.id, current.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: current.id,
      actorId: member.id,
      action: "ai.changed",
      target: JSON.stringify(body),
      at: now,
    }),
  ]);
  return c.json({ ok: true });
});

/**
 * Step 4.02: a draft task from one sentence. The lists the model may choose from are what this person could pick in the
 * New task form: the team's people (or only themselves, for a guest), the projects they may make a task in, and the
 * team's skills. Nothing is saved: the draft opens in the form, and saving it runs the usual checks.
 */
/**
 * What a draft may choose from: projects this person can see and could make a task in for themselves, the team's
 * people (only themselves for someone who may not see the team's list, fixed decision 7) and the team's skills.
 */
async function draftChoices(db: Db, auth: AuthContext) {
  const { member, team } = auth;
  const visibleIds = await auth.allowedProjectIds();
  const projectRows =
    visibleIds.length === 0
      ? []
      : await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(
            and(
              eq(projects.teamId, team.id),
              isNull(projects.archivedAt),
              inArray(projects.id, visibleIds),
            ),
          )
          .orderBy(asc(projects.sort), asc(projects.name));
  const makeable: { id: string; name: string }[] = [];
  for (const project of projectRows) {
    if (await allowed(auth, "create_task", { projectId: project.id, assigneeId: member.id })) {
      makeable.push(project);
    }
  }
  const people = (await allowed(auth, "see_availability"))
    ? await db
        .select({ id: members.id, name: members.name })
        .from(members)
        .where(and(eq(members.teamId, team.id), inArray(members.status, ["active", "invited"])))
        .orderBy(asc(members.name))
    : [{ id: member.id, name: member.name }];
  const skillRows = await db
    .select({ id: skills.id, name: skills.name })
    .from(skills)
    .where(eq(skills.teamId, team.id))
    .orderBy(asc(skills.name));
  const choices: DraftChoices = {
    writerId: member.id,
    people,
    projects: makeable,
    skills: skillRows,
  };
  return { choices, visible: projectRows };
}

ai.post("/task-draft", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { member, team } = auth;
  const { sentence } = await parseJson(c, taskDraftRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const { choices } = await draftChoices(db, auth);
  const { data, refs } = draftInput(sentence, choices, team.timezone, now);
  const result = await askAi(
    c.env,
    db,
    { memberId: member.id, team },
    {
      feature: "task_from_sentence",
      prompt: TASK_DRAFT_PROMPT,
      data,
      task: TASK_DRAFT_TASK,
      schema: modelDraftSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  return c.json<TaskDraftResponse>({
    draft: resolveDraft(result.value, sentence, refs, choices, team.timezone, now),
  });
});

/**
 * Step 4.04: notes to proposed tasks and decisions. Saves nothing: the notes aren't stored or logged, and what the
 * person keeps is created afterwards through the normal task and decision routes, with their checks.
 */
ai.post("/notes", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { member, team } = auth;
  const { notes } = await parseJson(c, notesRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const { choices, visible } = await draftChoices(db, auth);
  // Decisions are asked for only from someone who may record one somewhere (step 3.04).
  const decisionProjects = new Set<string>();
  for (const project of visible) {
    if (await allowed(auth, "record_decision", { projectId: project.id })) {
      decisionProjects.add(project.id);
    }
  }
  const mayRecord =
    decisionProjects.size > 0 || (await allowed(auth, "record_decision", { projectId: null }));
  const { data, refs } = notesInput(notes, choices, team.timezone, now);
  const result = await askAi(
    c.env,
    db,
    { memberId: member.id, team },
    {
      feature: "notes_to_tasks",
      prompt: NOTES_PROMPT,
      data,
      task: notesTask(mayRecord),
      schema: notesAnswerSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  return c.json<NotesResponse>(
    resolveNotes(
      result.value,
      notes,
      refs,
      choices,
      mayRecord ? decisionProjects : null,
      team.timezone,
      now,
    ),
  );
});

/** Step 4.03: the text of a task or a guide this person may read, as one markdown document. Otherwise 404. */
async function loadSource(db: Db, auth: AuthContext, target: AiTarget) {
  if (target.kind === "guide") return guideSource(await findReadableGuide(db, auth, target.id));
  const task = await findVisibleTask(db, auth, target.id);
  const items = await db
    .select({ label: checklistItems.label })
    .from(checklistItems)
    .where(and(eq(checklistItems.taskId, task.id), eq(checklistItems.teamId, auth.team.id)))
    .orderBy(asc(checklistItems.sort), asc(checklistItems.id));
  return taskSource({
    title: task.title,
    details: task.details,
    doneExample: task.doneExampleMd,
    checklist: items.map((item) => item.label),
  });
}

/**
 * Step 4.03: a rewrite of a task or guide, from the cache when this exact content was done before. A cached answer
 * costs nothing, so it's served even when the month's budget is used up; the switches still apply.
 */
async function rewrite(
  c: { env: AppEnv["Bindings"]; var: { auth: AuthContext } },
  target: AiTarget,
  feature: "explain" | "translate",
  language: LanguageCode | null,
): Promise<AiRewriteResponse> {
  const auth = c.var.auth;
  if (!aiConfig(c.env)) throw aiUnavailableError("off");
  if (!auth.team.aiEnabled) throw aiUnavailableError("team_off");
  const db = getDb(c.env);
  const source = fitSource(await loadSource(db, auth, target));
  const prompt: AiPrompt = feature === "explain" ? EXPLAIN_PROMPT : TRANSLATE_PROMPT;
  const hash = await rewriteHash(prompt, language ?? "", source.text);
  const [hit] = await db
    .select({ answer: aiCache.answer })
    .from(aiCache)
    .where(
      and(
        eq(aiCache.teamId, auth.team.id),
        eq(aiCache.feature, feature),
        eq(aiCache.language, language ?? ""),
        eq(aiCache.contentHash, hash),
      ),
    );
  if (hit) return { markdown: hit.answer, language, cached: true, cut: source.cut };

  const kept = protect(source.text);
  const result = await askAi(
    c.env,
    db,
    { memberId: auth.member.id, team: auth.team },
    {
      feature,
      prompt,
      data: [{ name: "source", text: kept.text }],
      task: feature === "explain" ? EXPLAIN_TASK : translateTask(language ?? "en"),
      schema: rewriteAnswerSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  // A translation keeps every protected part exactly once; an explanation may skip one but never invent one.
  const markdown = restore(result.value.markdown, kept.pieces, feature === "translate");
  if (markdown === null || !markdown.trim()) throw aiUnavailableError("invalid_answer");
  await db
    .insert(aiCache)
    .values({
      id: ulid(),
      teamId: auth.team.id,
      feature,
      language: language ?? "",
      contentHash: hash,
      answer: markdown,
      createdAt: Date.now(),
    })
    .onConflictDoNothing();
  return { markdown, language, cached: false, cut: source.cut };
}

ai.post("/explain", requireCan("use_ai"), async (c) => {
  const { target } = await parseJson(c, explainRequestSchema);
  return c.json<AiRewriteResponse>(await rewrite(c, target, "explain", null));
});

ai.post("/translate", requireCan("use_ai"), async (c) => {
  const { target, language } = await parseJson(c, translateRequestSchema);
  if (!readTeamLanguages(c.var.auth.team.aiLanguages).includes(language)) {
    throw apiError(400, "language_not_offered");
  }
  return c.json<AiRewriteResponse>(await rewrite(c, target, "translate", language));
});

/**
 * Step 4.05: what a pre-review is checked against, for a task this person can see: the checklist, "what done looks
 * like", the task's text and its guides.
 */
async function preReviewOf(
  c: { env: AppEnv["Bindings"]; var: { auth: AuthContext } },
  db: Db,
  task: Awaited<ReturnType<typeof findVisibleTask>>,
  handIn: HandIn,
): Promise<PreReview> {
  const auth = c.var.auth;
  const items = await db
    .select({ label: checklistItems.label })
    .from(checklistItems)
    .where(and(eq(checklistItems.taskId, task.id), eq(checklistItems.teamId, auth.team.id)))
    .orderBy(asc(checklistItems.sort), asc(checklistItems.id));
  const points = pointsOf(
    items.map((item) => item.label),
    task.doneExampleMd,
  );
  const guides = await resolveTaskGuides(db, auth, task);
  const result = await askAi(
    c.env,
    db,
    { memberId: auth.member.id, team: auth.team },
    {
      feature: "pre_review",
      prompt: PRE_REVIEW_PROMPT,
      data: preReviewInput(task, points, guides, handIn),
      task: PRE_REVIEW_TASK,
      schema: preReviewAnswerSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  return resolvePreReview(result.value, points, handIn.note);
}

/**
 * Step 4.05: the pre-review of the latest hand-in, for whoever may review it. Made once per hand-in and kept, so
 * opening the task again costs nothing. It never changes the task: approving and sending back stay the reviewer's.
 * Anyone else, including the person who handed it in, gets 404.
 */
ai.post("/pre-review", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { taskId } = await parseJson(c, preReviewRequestSchema);
  const db = getDb(c.env);
  const task = await findVisibleTask(db, auth, taskId);
  if (task.status !== "submitted" || !mayReview(await actorFor(auth), task)) {
    throw apiError(404, "not_found");
  }
  const [latest] = await db
    .select({
      id: submissions.id,
      round: submissions.round,
      note: submissions.noteMd,
      links: submissions.links,
    })
    .from(submissions)
    .where(and(eq(submissions.taskId, task.id), eq(submissions.teamId, auth.team.id)))
    .orderBy(desc(submissions.round))
    .limit(1);
  if (!latest) throw apiError(404, "not_found");
  // As with 4.03's cache: a kept answer costs nothing, so the budget doesn't hide it, but the switches do.
  if (!aiConfig(c.env)) throw aiUnavailableError("off");
  if (!auth.team.aiEnabled) throw aiUnavailableError("team_off");

  const [kept] = await db
    .select({ answer: aiPreReviews.answer, promptVersion: aiPreReviews.promptVersion })
    .from(aiPreReviews)
    .where(and(eq(aiPreReviews.submissionId, latest.id), eq(aiPreReviews.teamId, auth.team.id)));
  const keptAnswer = kept ? preReviewSchema.safeParse(kept.answer) : null;
  if (keptAnswer?.success && kept?.promptVersion === PRE_REVIEW_PROMPT.version) {
    return c.json<PreReviewResponse>({ preReview: keptAnswer.data, round: latest.round });
  }

  const [files] = await db
    .select({ n: count() })
    .from(attachments)
    .where(and(eq(attachments.submissionId, latest.id), eq(attachments.teamId, auth.team.id)));
  const preReview = await preReviewOf(c, db, task, {
    note: latest.note,
    links: Array.isArray(latest.links) ? latest.links : [],
    files: files?.n ?? 0,
  });
  if (kept) {
    await db
      .update(aiPreReviews)
      .set({ answer: preReview, promptVersion: PRE_REVIEW_PROMPT.version, createdAt: Date.now() })
      .where(and(eq(aiPreReviews.submissionId, latest.id), eq(aiPreReviews.teamId, auth.team.id)));
  } else {
    await db
      .insert(aiPreReviews)
      .values({
        id: ulid(),
        teamId: auth.team.id,
        submissionId: latest.id,
        answer: preReview,
        promptVersion: PRE_REVIEW_PROMPT.version,
        createdAt: Date.now(),
      })
      .onConflictDoNothing();
  }
  return c.json<PreReviewResponse>({ preReview, round: latest.round });
});

/**
 * Step 4.05: the person doing the task checks their hand-in before sending it, when the team allows it. The draft
 * note isn't stored or logged, and nothing about the task changes. 404 for anyone who couldn't hand the task in.
 */
ai.post("/pre-review/preview", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, preReviewPreviewRequestSchema);
  const db = getDb(c.env);
  const task = await findVisibleTask(db, auth, body.taskId);
  if (!auth.team.aiPreReviewOwn || !maySubmit(await actorFor(auth), task)) {
    throw apiError(404, "not_found");
  }
  const preReview = await preReviewOf(c, db, task, {
    note: body.note,
    links: body.links,
    files: 0,
  });
  return c.json<PreReviewPreviewResponse>({ preReview });
});

/** Who "Ask <name>" mentions: the reviewer, else whoever made the task; nobody when that's the asker themselves. */
async function askWhoFor(
  db: Db,
  auth: AuthContext,
  task: { reviewerId: string | null; createdBy: string },
): Promise<TaskQuestionsResponse["askWho"]> {
  const id = task.reviewerId ?? task.createdBy;
  if (id === auth.member.id) return null;
  const [person] = await db
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(and(eq(members.id, id), eq(members.teamId, auth.team.id)));
  return person ?? null;
}

const questionColumns = {
  id: taskQuestions.id,
  memberId: taskQuestions.memberId,
  memberName: members.name,
  question: taskQuestions.question,
  answer: taskQuestions.answer,
  answeredFrom: taskQuestions.answeredFrom,
  quote: taskQuestions.quote,
  guideId: taskQuestions.guideId,
  guideTitle: guidesTable.title,
  at: taskQuestions.at,
};

/**
 * Step 4.06: a question about a task, answered only from the task, its checklist, its guides and its prompt. The
 * question and answer are kept on the task, where anyone who can see the task can read them.
 */
ai.post("/ask", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { taskId, question } = await parseJson(c, askTaskRequestSchema);
  const db = getDb(c.env);
  const task = await findVisibleTask(db, auth, taskId);
  const [items, promptRows, guides] = await Promise.all([
    db
      .select({ label: checklistItems.label })
      .from(checklistItems)
      .where(and(eq(checklistItems.taskId, task.id), eq(checklistItems.teamId, auth.team.id)))
      .orderBy(asc(checklistItems.sort), asc(checklistItems.id)),
    task.promptVersionId
      ? db
          .select({ body: promptVersions.body })
          .from(promptVersions)
          .where(
            and(
              eq(promptVersions.id, task.promptVersionId),
              eq(promptVersions.teamId, auth.team.id),
            ),
          )
      : Promise.resolve([]),
    resolveTaskGuides(db, auth, task),
  ]);
  const material = {
    task: {
      title: task.title,
      details: task.details,
      doneExample: task.doneExampleMd,
      checklist: items.map((item) => item.label),
    },
    guides: guides.map((guide) => ({ id: guide.id, title: guide.title, body: guide.body })),
    prompt: promptRows[0]?.body ?? null,
  };
  const result = await askAi(
    c.env,
    db,
    { memberId: auth.member.id, team: auth.team },
    {
      feature: "ask_task",
      prompt: ASK_PROMPT,
      data: askInput(material, question),
      task: ASK_TASK,
      schema: askAnswerSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  const resolved = resolveAsk(result.value, material);

  const now = Date.now();
  const id = ulid(now);
  await db.batch([
    db.insert(taskQuestions).values({
      id,
      teamId: auth.team.id,
      taskId: task.id,
      memberId: auth.member.id,
      question,
      answer: resolved.answer,
      answeredFrom: resolved.answeredFrom,
      quote: resolved.quote,
      guideId: resolved.guideId,
      at: now,
    }),
    ...guides.map((guide) =>
      db
        .insert(taskQuestionGuides)
        .values({ teamId: auth.team.id, questionId: id, guideId: guide.id }),
    ),
  ]);
  const saved: TaskQuestion = {
    id,
    memberId: auth.member.id,
    memberName: auth.member.name,
    question,
    ...resolved,
    guideTitle: guides.find((guide) => guide.id === resolved.guideId)?.title ?? null,
    at: now,
  };
  return c.json<AskTaskResponse>({ question: saved, askWho: await askWhoFor(db, auth, task) });
});

/** Step 4.06: the questions asked on a task, newest first, for anyone who can see the task. */
ai.get("/questions", async (c) => {
  const auth = c.var.auth;
  const { taskId } = parseQuery(c, taskQuestionsQuerySchema);
  const db = getDb(c.env);
  const task = await findVisibleTask(db, auth, taskId);
  const rows = await db
    .select(questionColumns)
    .from(taskQuestions)
    .innerJoin(members, eq(members.id, taskQuestions.memberId))
    .leftJoin(
      guidesTable,
      and(eq(guidesTable.id, taskQuestions.guideId), eq(guidesTable.teamId, auth.team.id)),
    )
    .where(and(eq(taskQuestions.taskId, task.id), eq(taskQuestions.teamId, auth.team.id)))
    .orderBy(desc(taskQuestions.at), desc(taskQuestions.id))
    .limit(MAX_TASK_QUESTIONS);
  return c.json<TaskQuestionsResponse>({
    questions: rows,
    askWho: await askWhoFor(db, auth, task),
  });
});

/**
 * Step 4.06: the questions a guide couldn't answer, newest first, for owners, admins and leads, so the guide can be
 * fixed. Only questions on tasks the viewer can see, so the list never shows a task they couldn't open.
 */
ai.get("/guide-gaps", requireCan("see_guide_gaps"), async (c) => {
  const auth = c.var.auth;
  const { guideId } = parseQuery(c, guideGapsQuerySchema);
  const db = getDb(c.env);
  const guide = await findReadableGuide(db, auth, guideId);
  const visible = await auth.allowedProjectIds();
  if (visible.length === 0) return c.json<GuideGapsResponse>({ gaps: [] });
  const gaps = await db
    .select({
      id: taskQuestions.id,
      taskId: tasksTable.id,
      taskTitle: tasksTable.title,
      memberName: members.name,
      question: taskQuestions.question,
      at: taskQuestions.at,
    })
    .from(taskQuestionGuides)
    .innerJoin(taskQuestions, eq(taskQuestions.id, taskQuestionGuides.questionId))
    .innerJoin(tasksTable, eq(tasksTable.id, taskQuestions.taskId))
    .innerJoin(members, eq(members.id, taskQuestions.memberId))
    .where(
      and(
        eq(taskQuestionGuides.guideId, guide.id),
        eq(taskQuestionGuides.teamId, auth.team.id),
        eq(taskQuestions.teamId, auth.team.id),
        eq(taskQuestions.answeredFrom, "not_found"),
        eq(tasksTable.teamId, auth.team.id),
        isNull(tasksTable.archivedAt),
        inArray(tasksTable.projectId, visible),
      ),
    )
    .orderBy(desc(taskQuestions.at), desc(taskQuestions.id))
    .limit(MAX_TASK_QUESTIONS);
  return c.json<GuideGapsResponse>({ gaps });
});

/**
 * Step 4.07: one suggested next step per task on the risk radar. Only tasks the radar is showing this person right now
 * are sent, whatever ids the request names, so it can't be used to read other tasks. Nothing is stored.
 */
ai.post("/risk-advice", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { taskIds } = await parseJson(c, riskAdviceRequestSchema);
  const db = getDb(c.env);
  const radar = await riskRadar(db, auth.team, await riskProjectIds(auth), Date.now());
  const wanted = new Set(taskIds);
  const shown = radar.tasks.filter((task) => wanted.has(task.id));
  if (shown.length === 0) return c.json<RiskAdviceResponse>({ advice: [] });
  const result = await askAi(
    c.env,
    db,
    { memberId: auth.member.id, team: auth.team },
    {
      feature: "risk_radar",
      prompt: RISK_ADVICE_PROMPT,
      data: riskAdviceInput(shown, (ms) => zonedDay(ms, auth.team.timezone)),
      task: RISK_ADVICE_TASK,
      schema: riskAdviceAnswerSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  return c.json<RiskAdviceResponse>({ advice: resolveRiskAdvice(result.value, shown) });
});

/**
 * Step 4.08: three paragraphs for a weekly review's notes, from its facts. Only for a review still in draft, and
 * only shown back to the owner or admin who asked: they edit, save and publish it as before.
 */
ai.post("/review-summary", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { reviewId } = await parseJson(c, reviewSummaryRequestSchema);
  if (!(await allowed(auth, "manage_weekly_review"))) throw apiError(404, "not_found");
  const db = getDb(c.env);
  const actor = await actorFor(auth);
  const row = await findReview(db, auth, actor, reviewId);
  if (row.publishedAt !== null) throw apiError(409, "review_published");
  const facts = reviewDraftFacts(await detailFor(db, auth, actor, row));
  const result = await askAi(
    c.env,
    db,
    { memberId: auth.member.id, team: auth.team },
    {
      feature: "draft_update",
      prompt: REVIEW_SUMMARY_PROMPT,
      data: factsInput(facts),
      task: REVIEW_SUMMARY_TASK,
      schema: reviewSummaryAnswerSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  return c.json<ReviewSummaryResponse>({
    sections: resolveReviewSummary(result.value, facts),
    facts,
  });
});

/** Step 4.08: a monthly update drafted from the month's facts. Nothing is saved until the owner saves it. */
ai.post("/monthly-update", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { month, audience } = await parseJson(c, draftMonthlyUpdateRequestSchema);
  if (!(await allowed(auth, "manage_updates"))) throw apiError(404, "not_found");
  const now = Date.now();
  if (month > zonedDay(now, auth.team.timezone).slice(0, 7)) throw apiError(400, "month_in_future");
  const db = getDb(c.env);
  const facts = await monthFacts(db, auth.team, month, now);
  const result = await askAi(
    c.env,
    db,
    { memberId: auth.member.id, team: auth.team },
    {
      feature: "draft_update",
      prompt: monthlyUpdatePrompt(audience),
      data: factsInput(facts),
      task: monthlyUpdateTask(month),
      schema: monthlyUpdateAnswerSchema,
    },
  );
  if (!result.ok) throw aiUnavailableError(result.reason);
  return c.json<DraftMonthlyUpdateResponse>({
    month,
    audience,
    sections: resolveMonthlyUpdate(result.value, facts),
    facts,
  });
});
