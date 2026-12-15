import {
  LIMIT_KEYS,
  limitsFor,
  nextPlan,
  type PlanId,
  planIdSchema,
  planInForce,
  type PlanLimits,
  type Role,
  type UsageResponse,
} from "@tishu/shared";
import { and, count, eq, inArray, ne } from "drizzle-orm";
import { spentThisMonth } from "../ai/client";
import type { Db } from "../db/client";
import { members, teams } from "../db/schema";
import { apiError } from "./http";

/**
 * Step 5.04: plans and limits. Each check here only stops something new being added; nothing a team already has is
 * ever deleted or hidden when it is over a limit (after a plan ends, say). The table itself is in packages/shared.
 */

type PlanTeam = { id: string; plan: string; planUntil: number | null };
type PlanEnv = { ENVIRONMENT?: string; PLAN_LIMITS?: string };

/**
 * The seat, storage and map-history limits are lifted only on a developer's machine with `PLAN_LIMITS` set to "off",
 * so the end-to-end tests can keep adding people to the sample team. Anywhere else they always apply.
 */
export function limitsLifted(env: PlanEnv) {
  return env.ENVIRONMENT === "local" && env.PLAN_LIMITS === "off";
}

export function teamPlan(team: PlanTeam, now: number): PlanId {
  return planInForce(team.plan, team.planUntil, now);
}

export function teamLimits(team: PlanTeam, now: number): PlanLimits {
  return limitsFor(teamPlan(team, now));
}

/** Seats count people who can get in, or will once they accept: active and invited. Guests have their own count. */
const SEAT_STATUSES = ["active", "invited"] as const;

async function seatCounts(db: Db, teamId: string) {
  const rows = await db
    .select({ role: members.role, n: count() })
    .from(members)
    .where(and(eq(members.teamId, teamId), inArray(members.status, [...SEAT_STATUSES])))
    .groupBy(members.role);
  let people = 0;
  let guests = 0;
  for (const row of rows) {
    if (row.role === "guest") guests += row.n;
    else people += row.n;
  }
  return { members: people, guests };
}

/**
 * Throws 409 when one more seat of this role would go past the plan. `excludeMemberId` leaves out the person being
 * changed, for a role change or a return, so they aren't counted twice.
 */
export async function checkSeatFree(
  env: PlanEnv,
  db: Db,
  team: PlanTeam,
  role: Role,
  now: number,
  excludeMemberId?: string,
) {
  if (limitsLifted(env)) return;
  const limits = teamLimits(team, now);
  const guest = role === "guest";
  const [row] = await db
    .select({ n: count() })
    .from(members)
    .where(
      and(
        eq(members.teamId, team.id),
        inArray(members.status, [...SEAT_STATUSES]),
        guest ? eq(members.role, "guest") : ne(members.role, "guest"),
        ...(excludeMemberId ? [ne(members.id, excludeMemberId)] : []),
      ),
    );
  const used = row?.n ?? 0;
  if (guest ? used >= limits.guests : used >= limits.members) {
    throw apiError(409, guest ? "plan_limit_guests" : "plan_limit_members");
  }
}

/** Throws 409 when a file of this many bytes would take the team past its storage. Reads the live total. */
export async function checkStorageFree(
  env: PlanEnv,
  db: Db,
  team: PlanTeam,
  bytes: number,
  now: number,
) {
  if (limitsLifted(env)) return;
  const [row] = await db
    .select({ used: teams.storageBytes })
    .from(teams)
    .where(eq(teams.id, team.id));
  if ((row?.used ?? 0) + bytes > teamLimits(team, now).storageBytes) {
    throw apiError(409, "plan_limit_storage");
  }
}

/** The AI spend cap a plan sets, which a team's own budget and the deployment's default can only lower. */
export function planAiCapMicros(team: PlanTeam, now: number) {
  return teamLimits(team, now).aiMonthlyMicros;
}

/** The usage page: each limit, what's used, and what the next plan gives. */
export async function usageFor(
  db: Db,
  team: PlanTeam & { timezone: string; storageBytes: number },
  now: number,
): Promise<UsageResponse> {
  const plan = teamPlan(team, now);
  const stored = planIdSchema.safeParse(team.plan);
  const limits = limitsFor(plan);
  const next = nextPlan(plan);
  const nextLimits = next ? limitsFor(next) : null;
  const seats = await seatCounts(db, team.id);
  const used: Record<(typeof LIMIT_KEYS)[number], number | null> = {
    members: seats.members,
    guests: seats.guests,
    storageBytes: team.storageBytes,
    aiMonthlyMicros: Math.round(await spentThisMonth(db, team, now)),
    // Outside share links arrive in step 5.10; until then a team has none.
    shareLinks: 0,
    mapHistoryDays: null,
  };
  return {
    plan,
    stored: stored.success ? stored.data : "free",
    planUntil: team.planUntil,
    expired: stored.success && plan !== stored.data,
    next,
    limits: LIMIT_KEYS.map((key) => ({
      key,
      used: used[key],
      limit: limits[key],
      next: nextLimits ? nextLimits[key] : null,
    })),
  };
}
