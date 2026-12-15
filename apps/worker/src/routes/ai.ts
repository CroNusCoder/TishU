import {
  type AiOverviewResponse,
  type AiStatusResponse,
  MICROS_PER_USD,
  thisMonthIn,
  updateAiRequestSchema,
} from "@tishu/shared";
import { and, desc, eq, gte, lte, sql, sum, count } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { aiBlockedReason } from "../ai/client";
import { aiConfig, defaultBudgetMicros, teamBudgetMicros } from "../ai/config";
import { allowed, requireCan } from "../auth/permissions";
import { getDb } from "../db/client";
import { aiUsage, auditLog, members, teams } from "../db/schema";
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
