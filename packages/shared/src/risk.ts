import { z } from "zod";
import { weekdayOf } from "./timezone";
import { awayDays, type AwaySpan } from "./availability";

/**
 * Step 4.07: the risk radar. A score per open task from rules only, worked out the same way wherever it's shown.
 * AI never changes it: at most it adds a sentence beside it.
 *
 * Each rule gives points and a reason; the score is their sum, capped at 100. A task is "at risk" from 30.
 * - overdue: 40, plus 5 a day overdue, to 60;
 * - behind: the share of the time gone, less the share of the work done (the checklist, or the status when there is
 *   none), when that gap is a quarter or more: 40 points for the whole gap;
 * - quiet: no update, comment or hand-in for 3 days or more: 4 points a day after the second, to 20;
 * - away: the assignee is away on working days before the deadline: 8 a day, to 25;
 * - late before: at least 3 tasks finished in the last 90 days, and 30% or more of them late: 20 points for all late;
 * - blocked: a check-in on the task's branch from today or yesterday still says someone is blocked: 25;
 * - sent back: each review round that asked for changes: 8, to 20.
 */

const DAY = 86_400_000;

export const RISK_RULES = {
  /** Open tasks due within this many days (or already overdue) are scored. */
  windowDays: 7,
  /** At this score or more, a task is at risk. */
  threshold: 30,
  /** "At risk this week" shows at most this many. */
  listMax: 10,
  scoreMax: 100,
  overdueBase: 40,
  overduePerDay: 5,
  overdueMax: 60,
  behindMin: 0.25,
  behindWeight: 40,
  quietAfterDays: 3,
  quietPerDay: 4,
  quietMax: 20,
  awayPerDay: 8,
  awayMax: 25,
  lateLookbackDays: 90,
  lateMinFinished: 3,
  lateRateMin: 0.3,
  lateWeight: 20,
  blocked: 25,
  sentBackPer: 8,
  sentBackMax: 20,
} as const;

const OPEN_STATUSES = ["todo", "doing", "submitted", "changes_requested"] as const;
type OpenStatus = (typeof OPEN_STATUSES)[number];

/** How far along a task is when it has no checklist: its status is all there is to go on. */
const STATUS_PROGRESS: Record<OpenStatus, number> = {
  todo: 0,
  doing: 0.5,
  changes_requested: 0.5,
  submitted: 0.9,
};

export const riskReasonSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("overdue"),
    points: z.number(),
    days: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal("behind"),
    points: z.number(),
    /** 0 to 1. */
    done: z.number(),
    /** 0 to 1. */
    timeUsed: z.number(),
    fromChecklist: z.boolean(),
  }),
  z.object({ kind: z.literal("quiet"), points: z.number(), days: z.number().int().positive() }),
  z.object({ kind: z.literal("away"), points: z.number(), days: z.number().int().positive() }),
  z.object({
    kind: z.literal("late_before"),
    points: z.number(),
    late: z.number().int().nonnegative(),
    finished: z.number().int().positive(),
  }),
  z.object({ kind: z.literal("blocked"), points: z.number(), count: z.number().int().positive() }),
  z.object({
    kind: z.literal("sent_back"),
    points: z.number(),
    rounds: z.number().int().positive(),
  }),
]);
export type RiskReason = z.infer<typeof riskReasonSchema>;

/** What the rules need to know about one open task. Days and counts are worked out by the caller. */
export interface RiskFacts {
  status: OpenStatus;
  createdAt: number;
  dueAt: number;
  checklistDone: number;
  checklistTotal: number;
  /** The newest change to the task, comment on it or hand-in of it. */
  lastActivityAt: number;
  /** The assignee's away working days from today to the deadline's day. 0 with no assignee. */
  awayDays: number;
  /** The assignee's tasks finished in the lookback, and how many of those were late. Null with no assignee. */
  history: { finished: number; late: number } | null;
  /** Check-ins on the task's branch, from today or yesterday, still flagged as blocked. */
  blocked: number;
  /** Review rounds that asked for changes. */
  sentBack: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

/** Every rule that fires for a task, strongest first, and the score. */
export function riskOf(facts: RiskFacts, now: number): { score: number; reasons: RiskReason[] } {
  const R = RISK_RULES;
  const reasons: RiskReason[] = [];

  if (facts.dueAt < now) {
    const days = Math.floor((now - facts.dueAt) / DAY);
    reasons.push({
      kind: "overdue",
      days,
      points: Math.min(R.overdueMax, R.overdueBase + days * R.overduePerDay),
    });
  } else {
    const span = facts.dueAt - facts.createdAt;
    const timeUsed = span <= 0 ? 1 : clamp01((now - facts.createdAt) / span);
    const fromChecklist = facts.checklistTotal > 0;
    const done = fromChecklist
      ? facts.checklistDone / facts.checklistTotal
      : STATUS_PROGRESS[facts.status];
    const gap = timeUsed - done;
    if (gap >= R.behindMin) {
      reasons.push({
        kind: "behind",
        done: round2(done),
        timeUsed: round2(timeUsed),
        fromChecklist,
        points: Math.round(gap * R.behindWeight),
      });
    }
  }

  const quietDays = Math.floor((now - facts.lastActivityAt) / DAY);
  if (quietDays >= R.quietAfterDays) {
    reasons.push({
      kind: "quiet",
      days: quietDays,
      points: Math.min(R.quietMax, (quietDays - R.quietAfterDays + 1) * R.quietPerDay),
    });
  }

  if (facts.awayDays > 0) {
    reasons.push({
      kind: "away",
      days: facts.awayDays,
      points: Math.min(R.awayMax, facts.awayDays * R.awayPerDay),
    });
  }

  const history = facts.history;
  if (history && history.finished >= R.lateMinFinished) {
    const rate = history.late / history.finished;
    if (rate >= R.lateRateMin) {
      reasons.push({
        kind: "late_before",
        late: history.late,
        finished: history.finished,
        points: Math.round(rate * R.lateWeight),
      });
    }
  }

  if (facts.blocked > 0) reasons.push({ kind: "blocked", count: facts.blocked, points: R.blocked });

  if (facts.sentBack > 0) {
    reasons.push({
      kind: "sent_back",
      rounds: facts.sentBack,
      points: Math.min(R.sentBackMax, facts.sentBack * R.sentBackPer),
    });
  }

  // Strongest first; on a tie, the order the rules are listed in, so the same facts always read the same way.
  const order = reasons.map((reason, i) => ({ reason, i }));
  order.sort((a, b) => b.reason.points - a.reason.points || a.i - b.i);
  const score = Math.min(
    R.scoreMax,
    reasons.reduce((sum, reason) => sum + reason.points, 0),
  );
  return { score, reasons: order.map(({ reason }) => reason) };
}

/** Highest score first; then the nearest deadline; then the id, so the list never reshuffles on a tie. */
export function compareRisk(
  a: { score: number; dueAt: number; id: string },
  b: { score: number; dueAt: number; id: string },
) {
  return b.score - a.score || a.dueAt - b.dueAt || a.id.localeCompare(b.id);
}

/** The away days that count: working days of the team from `fromDay` to `toDay`, both included. */
export function awayWorkingDays(
  spans: readonly AwaySpan[],
  fromDay: string,
  toDay: string,
  workingDays: readonly number[],
) {
  if (toDay < fromDay) return 0;
  let count = 0;
  for (const day of awayDays(spans, fromDay, toDay)) {
    if (workingDays.includes(weekdayOf(day))) count += 1;
  }
  return count;
}

/** The first day of the lookback for "late before", as a time. */
export const lateLookbackStart = (now: number) => now - RISK_RULES.lateLookbackDays * DAY;

/** The last moment a task's deadline can be and still be scored. */
export const riskWindowEnd = (now: number) => now + RISK_RULES.windowDays * DAY;

const percent = (value: number) => `${Math.round(value * 100)}%`;
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A reason in plain words. */
export function riskReasonText(reason: RiskReason): string {
  switch (reason.kind) {
    case "overdue":
      return reason.days === 0
        ? "Past its deadline today."
        : `${plural(reason.days, "day", "days")} past its deadline.`;
    case "behind":
      return reason.fromChecklist
        ? `${percent(reason.done)} of the checklist done with ${percent(reason.timeUsed)} of the time gone.`
        : `Not started or barely moving, with ${percent(reason.timeUsed)} of the time gone.`;
    case "quiet":
      return `No update, comment or hand-in for ${plural(reason.days, "day", "days")}.`;
    case "away":
      return `The person doing it is away ${plural(reason.days, "working day", "working days")} before the deadline.`;
    case "late_before":
      return `The person doing it finished ${reason.late} of their last ${reason.finished} tasks late.`;
    case "blocked":
      return reason.count === 1
        ? "A check-in on this branch says someone is blocked."
        : `${reason.count} check-ins on this branch say someone is blocked.`;
    case "sent_back":
      return `Sent back for changes ${reason.rounds === 1 ? "once" : `${reason.rounds} times`}.`;
  }
}

export const atRiskTaskSchema = z.object({
  id: z.string(),
  key: z.string(),
  title: z.string(),
  status: z.enum(OPEN_STATUSES),
  dueAt: z.number(),
  projectId: z.string(),
  projectName: z.string(),
  assigneeId: z.string().nullable(),
  assigneeName: z.string().nullable(),
  score: z.number().int(),
  /** The two strongest reasons. */
  reasons: z.array(riskReasonSchema).max(2),
});
export type AtRiskTask = z.infer<typeof atRiskTaskSchema>;

export const riskResponseSchema = z.object({
  /** The top tasks at risk, strongest first. */
  tasks: z.array(atRiskTaskSchema),
  /** Every project holding a task at risk, with how many, for the map's markers. */
  projects: z.array(z.object({ projectId: z.string(), count: z.number().int().positive() })),
  /** How many tasks are at risk in all, which can be more than the list shows. */
  total: z.number().int().nonnegative(),
});
export type RiskResponse = z.infer<typeof riskResponseSchema>;

/** Step 4.07: the optional AI sentence beside each task. Asked for on a press; never changes the score. */
export const riskAdviceRequestSchema = z
  .object({ taskIds: z.array(z.string().min(1).max(64)).min(1).max(RISK_RULES.listMax) })
  .strict();
export const riskAdviceResponseSchema = z.object({
  advice: z.array(z.object({ taskId: z.string(), sentence: z.string() })),
});
export type RiskAdviceResponse = z.infer<typeof riskAdviceResponseSchema>;
