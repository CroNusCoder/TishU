import {
  type AiOverviewResponse,
  type AiStatusResponse,
  MICROS_PER_USD,
  type TaskDraftResponse,
  taskDraftRequestSchema,
  thisMonthIn,
  updateAiRequestSchema,
} from "@tishu/shared";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql, sum, count } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { aiBlockedReason, aiUnavailableError, askAi } from "../ai/client";
import {
  type DraftChoices,
  draftInput,
  modelDraftSchema,
  resolveDraft,
  TASK_DRAFT_PROMPT,
  TASK_DRAFT_TASK,
} from "../ai/task-draft";
import { aiConfig, defaultBudgetMicros, teamBudgetMicros } from "../ai/config";
import { allowed, requireCan } from "../auth/permissions";
import { getDb } from "../db/client";
import { aiUsage, auditLog, members, projects, skills, teams } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

/** Step 4.01: the team's AI switch, budget and this month's use. */
export const ai = new Hono<AppEnv>();

/** Whether the app should offer AI features right now. Asked by every screen that has one. */
ai.get("/status", async (c) => {
  const auth = c.var.auth;
  if (!(await allowed(auth, "use_ai"))) {
    return c.json<AiStatusResponse>({ available: false, reason: "off" });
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
ai.post("/task-draft", requireCan("use_ai"), async (c) => {
  const auth = c.var.auth;
  const { member, team } = auth;
  const { sentence } = await parseJson(c, taskDraftRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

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
  // Guests don't see the team's list of people (fixed decision 7), so theirs holds only themselves.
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
