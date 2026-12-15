import {
  type AiOverviewResponse,
  type AiRewriteResponse,
  type AiStatusResponse,
  type AiTarget,
  explainRequestSchema,
  type NotesResponse,
  notesRequestSchema,
  type LanguageCode,
  readTeamLanguages,
  translateRequestSchema,
  MICROS_PER_USD,
  type TaskDraftResponse,
  taskDraftRequestSchema,
  thisMonthIn,
  updateAiRequestSchema,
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
import { NOTES_PROMPT, notesAnswerSchema, notesInput, notesTask, resolveNotes } from "../ai/notes";
import { aiConfig, defaultBudgetMicros, teamBudgetMicros } from "../ai/config";
import { allowed, requireCan } from "../auth/permissions";
import { getDb } from "../db/client";
import {
  aiCache,
  aiUsage,
  auditLog,
  checklistItems,
  members,
  projects,
  skills,
  teams,
} from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";
import type { Db } from "../db/client";
import { findReadableGuide } from "./guides";
import { findVisibleTask } from "./tasks";

/** Step 4.01: the team's AI switch, budget and this month's use. */
export const ai = new Hono<AppEnv>();

/** Whether the app should offer AI features right now. Asked by every screen that has one. */
ai.get("/status", async (c) => {
  const auth = c.var.auth;
  if (!(await allowed(auth, "use_ai"))) {
    return c.json<AiStatusResponse>({ available: false, reason: "off", languages: [] });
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

  const maxBudget = config?.teamMonthlyBudgetMicros ?? defaultBudgetMicros(c.env);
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

  const db = getDb(c.env);
  const now = Date.now();
  await db.batch([
    db
      .update(teams)
      .set({
        ...(body.enabled === undefined ? {} : { aiEnabled: body.enabled }),
        ...(budgetMicros === undefined ? {} : { aiMonthlyBudgetMicros: budgetMicros }),
        ...(body.languages === undefined ? {} : { aiLanguages: body.languages }),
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
