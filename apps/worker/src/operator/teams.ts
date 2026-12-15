import {
  type OperatorTeam,
  OPERATOR_PAGE_SIZE,
  planIdSchema,
  planInForce,
  thisMonthIn,
  zonedDay,
} from "@tishu/shared";
import { and, count, desc, eq, gte, inArray, lt, max, or, sql, sum, type SQL } from "drizzle-orm";
import type { Db } from "../db/client";
import { aiUsage, members, sessions, teams } from "../db/schema";
import { requestsLast7Days } from "./requests";

/**
 * Step 5.07: each team's numbers for the operator. Only these columns are ever read from `teams`, and from the other
 * tables only counts, sums and times: nothing here can carry a team's work into an operator answer.
 */
const TEAM_COLUMNS = {
  id: teams.id,
  name: teams.name,
  timezone: teams.timezone,
  createdAt: teams.createdAt,
  plan: teams.plan,
  planUntil: teams.planUntil,
  billingStatus: teams.billingStatus,
  storageBytes: teams.storageBytes,
  suspendedAt: teams.suspendedAt,
  deletionDueAt: teams.deletionDueAt,
};
type TeamColumns = {
  id: string;
  name: string;
  timezone: string;
  createdAt: number;
  plan: string;
  planUntil: number | null;
  billingStatus: string | null;
  storageBytes: number;
  suspendedAt: number | null;
  deletionDueAt: number | null;
};

const SEAT_STATUSES = ["active", "invited"] as const;
/** Two bound values a team in the AI query, under D1's 100. */
const AI_CHUNK = 45;

export async function operatorTeamPage(
  env: Env,
  db: Db,
  query: { cursor?: string; q?: string },
  now: number,
): Promise<{ teams: OperatorTeam[]; nextCursor: string | null }> {
  const filters: SQL[] = [];
  if (query.cursor) filters.push(lt(teams.id, query.cursor));
  if (query.q) {
    // LIKE's own wildcards in what they typed are matched as themselves.
    const pattern = `%${query.q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const byName = sql`${teams.name} LIKE ${pattern} ESCAPE '\\'`;
    filters.push(or(eq(teams.id, query.q), byName) ?? byName);
  }
  const rows = await db
    .select(TEAM_COLUMNS)
    .from(teams)
    .where(filters.length > 0 ? and(...filters) : undefined)
    .orderBy(desc(teams.id))
    .limit(OPERATOR_PAGE_SIZE + 1);
  const page = rows.slice(0, OPERATOR_PAGE_SIZE);
  const summaries = await summarise(env, db, page, now);
  return {
    teams: summaries,
    nextCursor: rows.length > OPERATOR_PAGE_SIZE ? (page.at(-1)?.id ?? null) : null,
  };
}

export async function operatorTeam(
  env: Env,
  db: Db,
  teamId: string,
  now: number,
): Promise<OperatorTeam | null> {
  const [row] = await db.select(TEAM_COLUMNS).from(teams).where(eq(teams.id, teamId));
  if (!row) return null;
  const [summary] = await summarise(env, db, [row], now);
  return summary ?? null;
}

async function summarise(
  env: Env,
  db: Db,
  rows: TeamColumns[],
  now: number,
): Promise<OperatorTeam[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);

  const [seatRows, activeRows, aiRows, requests] = await Promise.all([
    db
      .select({ teamId: members.teamId, guest: sql<number>`${members.role} = 'guest'`, n: count() })
      .from(members)
      .where(and(inArray(members.teamId, ids), inArray(members.status, [...SEAT_STATUSES])))
      .groupBy(members.teamId, sql`${members.role} = 'guest'`),
    db
      .select({ teamId: sessions.teamId, last: max(sessions.lastSeenAt) })
      .from(sessions)
      .where(inArray(sessions.teamId, ids))
      .groupBy(sessions.teamId),
    aiThisMonth(db, rows, now),
    requestsLast7Days(env, ids),
  ]);

  const seats = new Map<string, { members: number; guests: number }>();
  for (const row of seatRows) {
    const entry = seats.get(row.teamId) ?? { members: 0, guests: 0 };
    if (Number(row.guest) === 1) entry.guests += row.n;
    else entry.members += row.n;
    seats.set(row.teamId, entry);
  }
  const lastSeen = new Map(activeRows.map((row) => [row.teamId, row.last]));

  return rows.map((row) => {
    const stored = planIdSchema.safeParse(row.plan);
    const last = lastSeen.get(row.id) ?? null;
    return {
      id: row.id,
      name: row.name,
      timezone: row.timezone,
      createdAt: row.createdAt,
      plan: planInForce(row.plan, row.planUntil, now),
      storedPlan: stored.success ? stored.data : "free",
      planUntil: row.planUntil,
      billingStatus: row.billingStatus,
      members: seats.get(row.id)?.members ?? 0,
      guests: seats.get(row.id)?.guests ?? 0,
      lastActiveDay: last === null ? null : zonedDay(last, row.timezone),
      storageBytes: Math.max(0, row.storageBytes),
      aiMonthMicros: Math.max(0, Math.round(aiRows.get(row.id) ?? 0)),
      requests7d: requests ? (requests.get(row.id) ?? 0) : null,
      suspendedAt: row.suspendedAt,
      deletionDueAt: row.deletionDueAt,
    };
  });
}

/** Each team's AI spend since the start of its own month. */
async function aiThisMonth(db: Db, rows: TeamColumns[], now: number) {
  const totals = new Map<string, number>();
  for (let i = 0; i < rows.length; i += AI_CHUNK) {
    const chunk = rows.slice(i, i + AI_CHUNK);
    const conditions = chunk.map((row) =>
      and(eq(aiUsage.teamId, row.id), gte(aiUsage.at, thisMonthIn(row.timezone, now).start)),
    );
    const result = await db
      .select({ teamId: aiUsage.teamId, total: sum(aiUsage.estimatedCost).mapWith(Number) })
      .from(aiUsage)
      .where(or(...conditions))
      .groupBy(aiUsage.teamId);
    for (const row of result) totals.set(row.teamId, row.total ?? 0);
  }
  return totals;
}
