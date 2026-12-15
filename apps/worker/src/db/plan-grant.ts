import { isIsoDay, type PlanId, planIdSchema, zonedDaySpan } from "@tishu/shared";
import { ulid } from "ulid";
import { insert, literal } from "./bootstrap";

/**
 * When a granted plan ends: through the whole of `untilDay` on the team's clock, or never. "past" when that day has
 * already ended. The script below and the operator console (step 5.07) both use it.
 */
export function grantedPlanUntil(
  team: { timezone: string },
  plan: PlanId,
  untilDay: string | null,
  now: number,
): number | null | "past" {
  if (plan === "free" || untilDay === null) return null;
  const until = zonedDaySpan(untilDay, team.timezone).end + 1;
  return until <= now ? "past" : until;
}

/**
 * Step 5.04: the operator grants a plan by hand, with `pnpm admin:grant-plan`. A paid plan can run to the end of a day
 * in the team's own time zone, or with no end. Granting "free" takes the team back to the free plan. Nothing is
 * deleted either way: a team over its new limits keeps everything and only can't add more.
 */
export function grantPlanStatements(
  team: { id: string; timezone: string },
  plan: PlanId,
  untilDay: string | null,
  now: number,
) {
  const until = grantedPlanUntil(team, plan, untilDay, now);
  if (until === "past") throw new Error("--until must be a day that hasn't ended yet");
  return [
    `UPDATE teams SET plan = ${literal(plan)}, plan_until = ${literal(until)}, changed_at = ${now} WHERE id = ${literal(team.id)};`,
    insert("audit_log", {
      id: ulid(now),
      team_id: team.id,
      action: "team.plan_granted",
      target: team.id,
      at: now,
    }),
  ];
}

export type GrantPlanArgs = {
  env: "staging" | "production";
  team: string;
  plan: PlanId;
  until: string | null;
};

/** Strict on purpose: this script writes to a remote database, so anything unexpected stops it. */
export function parseGrantPlanArgs(argv: string[]): GrantPlanArgs {
  const values = new Map<string, string>();
  const args = argv.filter((arg) => arg !== "--");
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--env" || flag === "--team" || flag === "--plan" || flag === "--until") {
      const value = args[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
      values.set(flag, value);
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  const env = values.get("--env");
  if (env !== "staging" && env !== "production") {
    throw new Error("--env must be staging or production");
  }
  const team = values.get("--team");
  // A team id (a ULID) or its slug: letters, digits and dashes only, so it can sit inside the SQL safely.
  if (team === undefined || !/^[A-Za-z0-9-]{1,64}$/.test(team)) {
    throw new Error("--team must be the team's id or slug");
  }
  const plan = planIdSchema.safeParse(values.get("--plan"));
  if (!plan.success) throw new Error(`--plan must be one of: ${planIdSchema.options.join(", ")}`);
  const until = values.get("--until") ?? null;
  if (until !== null && !isIsoDay(until)) throw new Error("--until must be a date like 2027-12-31");
  if (until !== null && plan.data === "free") throw new Error("The free plan has no end date");
  return { env, team, plan: plan.data, until };
}
