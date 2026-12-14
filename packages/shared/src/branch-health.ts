import { z } from "zod";

/**
 * Step 1.15: how a branch of the project map is doing, worked out the same way on the server and in the app.
 *
 * - red: an open task overdue by more than 48 hours, or an uncleared blocked check-in from today or yesterday;
 * - amber: any overdue task; open tasks with no task update, comment or check-in for 5 days; or someone on the branch
 *   whose end date is within 7 days and who still has open tasks there;
 * - green: open tasks and none of the above;
 * - grey: no open tasks.
 *
 * A parent shows the worst health of itself and everything under it.
 */
export const HEALTH_LEVELS = ["grey", "green", "amber", "red"] as const;
export const healthLevelSchema = z.enum(HEALTH_LEVELS);
export type HealthLevel = z.infer<typeof healthLevelSchema>;

const HOUR = 3_600_000;
export const HEALTH_RULES = {
  /** Overdue by more than this turns a branch red. */
  longOverdueMs: 48 * HOUR,
  /** Open work with no update, comment or check-in for this long turns a branch amber. */
  quietMs: 5 * 24 * HOUR,
  /** Someone whose end date is within this many days, with open tasks, turns a branch amber. */
  endingWithinDays: 7,
} as const;

export const healthReasonSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("long_overdue"), count: z.number().int().positive() }),
  z.object({ kind: z.literal("blocked"), count: z.number().int().positive() }),
  z.object({ kind: z.literal("overdue"), count: z.number().int().positive() }),
  z.object({ kind: z.literal("quiet"), lastActivityAt: z.number().nullable() }),
  z.object({ kind: z.literal("ending"), name: z.string(), endsOn: z.number() }),
  z.object({ kind: z.literal("on_track"), open: z.number().int().positive() }),
  z.object({ kind: z.literal("nothing_open") }),
]);
export type HealthReason = z.infer<typeof healthReasonSchema>;

export const branchHealthSchema = z.object({
  level: healthLevelSchema,
  reason: healthReasonSchema,
  /** The project the reason comes from, when it's one further down the branch. */
  from: z.object({ id: z.string(), name: z.string() }).nullable(),
});
export type BranchHealth = z.infer<typeof branchHealthSchema>;

/** What one project holds by itself, not counting the projects under it. */
export type BranchFacts = {
  open: number;
  overdue: number;
  /** Open tasks overdue by more than `HEALTH_RULES.longOverdueMs`. */
  longOverdue: number;
  /** Check-ins from today or yesterday (the team's days) that are still flagged as blocked. */
  blocked: number;
  /** The newest task update, comment or check-in here, or null when there has been none. */
  lastActivityAt: number | null;
  /** People whose end date falls within `HEALTH_RULES.endingWithinDays` and who still have open tasks here. */
  ending: { name: string; endsOn: number }[];
};

export const NO_FACTS: BranchFacts = {
  open: 0,
  overdue: 0,
  longOverdue: 0,
  blocked: 0,
  lastActivityAt: null,
  ending: [],
};

const rank = (level: HealthLevel) => HEALTH_LEVELS.indexOf(level);

/** One project's health from its own facts. */
export function health(facts: BranchFacts, now: number): Omit<BranchHealth, "from"> {
  if (facts.longOverdue > 0) {
    return { level: "red", reason: { kind: "long_overdue", count: facts.longOverdue } };
  }
  if (facts.blocked > 0) return { level: "red", reason: { kind: "blocked", count: facts.blocked } };
  if (facts.overdue > 0) {
    return { level: "amber", reason: { kind: "overdue", count: facts.overdue } };
  }
  if (facts.open > 0) {
    const quiet =
      facts.lastActivityAt === null || now - facts.lastActivityAt > HEALTH_RULES.quietMs;
    if (quiet) {
      return { level: "amber", reason: { kind: "quiet", lastActivityAt: facts.lastActivityAt } };
    }
    const soonest = [...facts.ending].sort((a, b) => a.endsOn - b.endsOn)[0];
    if (soonest) {
      return {
        level: "amber",
        reason: { kind: "ending", name: soonest.name, endsOn: soonest.endsOn },
      };
    }
    return { level: "green", reason: { kind: "on_track", open: facts.open } };
  }
  return { level: "grey", reason: { kind: "nothing_open" } };
}

/**
 * A parent's health: the worst of its own and its children's. On a tie its own reason wins, then the first child's, so
 * the map always names the nearest cause. Green speaks for the whole branch, counting `open` across it.
 */
export function rollUpHealth(
  own: Omit<BranchHealth, "from">,
  children: { id: string; name: string; health: BranchHealth }[],
  open: number,
): BranchHealth {
  let worst: BranchHealth = { ...own, from: null };
  for (const child of children) {
    if (rank(child.health.level) > rank(worst.level)) {
      worst = { ...child.health, from: child.health.from ?? { id: child.id, name: child.name } };
    }
  }
  if (worst.level === "green" && open > 0) {
    return { level: "green", reason: { kind: "on_track", open }, from: null };
  }
  return worst;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Words for the legend, so the colours never carry meaning alone. */
export const HEALTH_LABELS: Record<HealthLevel, string> = {
  red: "Needs help",
  amber: "Keep an eye on",
  green: "On track",
  grey: "Nothing open",
};

/** "Why this colour", in plain words. Dates use the team's timezone through `formatDay`. */
export function healthText(health: BranchHealth, formatDay: (at: number) => string): string {
  const { reason } = health;
  const where = health.from ? `${health.from.name}: ` : "";
  switch (reason.kind) {
    case "long_overdue":
      return `${where}${plural(reason.count, "task is", "tasks are")} more than 2 days overdue.`;
    case "blocked":
      return `${where}${plural(reason.count, "check-in says", "check-ins say")} someone is blocked.`;
    case "overdue":
      return `${where}${plural(reason.count, "task is", "tasks are")} overdue.`;
    case "quiet":
      return `${where}Open tasks with no update, comment or check-in for 5 days.`;
    case "ending":
      return `${where}${reason.name} finishes on ${formatDay(reason.endsOn)} and still has open tasks.`;
    case "on_track":
      return `${where}${plural(reason.open, "open task", "open tasks")}, none overdue or stuck.`;
    case "nothing_open":
      return "Nothing open here.";
  }
}
