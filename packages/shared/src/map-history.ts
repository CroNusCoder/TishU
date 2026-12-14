import { z } from "zod";
import {
  type BranchHealth,
  branchHealthSchema,
  HEALTH_LEVELS,
  type HealthLevel,
  type HealthReason,
  rollUpHealth,
} from "./branch-health";
import { isIsoDay } from "./dates";

/**
 * Step 3.07: the map on a past day. The cron run stores each project's own counts and health once a team day
 * (`map_snapshots`); a member's history rolls those up over the projects they see today, the same way the live map
 * does, so a past day never shows them more than today's map would.
 */

/** Snapshots are kept this many team days. */
export const MAP_HISTORY_DAYS = 180;
/** "Compare with last week" looks this many days back from the day on the slider. */
export const COMPARE_DAYS = 7;

const daySchema = z.string().refine(isIsoDay, { message: "Use a date like 2026-12-31" });

export const mapHistoryQuerySchema = z.object({ day: daySchema }).strict();
export type MapHistoryQuery = z.infer<typeof mapHistoryQuerySchema>;

export const historyNodeSchema = z.object({
  id: z.string(),
  /** False when the project had no snapshot that day: it didn't exist yet, so the map greys it. */
  existed: z.boolean(),
  open: z.number().int().nonnegative(),
  overdue: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  health: branchHealthSchema,
});
export type HistoryNode = z.infer<typeof historyNodeSchema>;

export const mapHistoryResponseSchema = z.object({
  day: z.string(),
  /** The oldest day with a snapshot, or null before the first one; the slider starts there. */
  oldestDay: z.string().nullable(),
  /** The newest day with a snapshot; the slider's last past day. */
  newestDay: z.string().nullable(),
  /** Whether any snapshot was taken that day. A day the cron missed has none. */
  taken: z.boolean(),
  /** Today's tree, in map order, with that day's numbers. */
  nodes: z.array(historyNodeSchema),
});
export type MapHistoryResponse = z.infer<typeof mapHistoryResponseSchema>;

/** One stored row: a project's own numbers that day, not its branch's. */
export type OwnSnapshot = {
  open: number;
  overdue: number;
  done: number;
  level: HealthLevel;
  reason: HealthReason;
};

type TreeRow = { id: string; parentId: string | null; name: string };

const NOTHING: Omit<BranchHealth, "from"> = { level: "grey", reason: { kind: "nothing_open" } };

/**
 * Rolls a day's snapshots up today's tree. `rows` is the tree this member sees today; `seen(id)` says whether they see
 * what's inside a project (members see the branches above theirs only as containers, as on the live map). A parent
 * shows the worst health of itself and its children, and counts what's under it.
 */
export function rollUpHistory(
  rows: readonly TreeRow[],
  own: ReadonlyMap<string, OwnSnapshot>,
  seen: (id: string) => boolean,
): HistoryNode[] {
  const ids = new Set(rows.map((row) => row.id));
  const children = new Map<string | null, TreeRow[]>();
  for (const row of rows) {
    const parent = row.parentId !== null && ids.has(row.parentId) ? row.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const out = new Map<string, HistoryNode>();
  const fill = (row: TreeRow): HistoryNode => {
    const snap = own.get(row.id);
    const mine = snap && seen(row.id) ? snap : undefined;
    const kids = (children.get(row.id) ?? []).map((child) => ({
      id: child.id,
      name: child.name,
      node: fill(child),
    }));
    const open = (mine?.open ?? 0) + kids.reduce((sum, kid) => sum + kid.node.open, 0);
    const node: HistoryNode = {
      id: row.id,
      existed: snap !== undefined,
      open,
      overdue: (mine?.overdue ?? 0) + kids.reduce((sum, kid) => sum + kid.node.overdue, 0),
      done: (mine?.done ?? 0) + kids.reduce((sum, kid) => sum + kid.node.done, 0),
      health: rollUpHealth(
        mine ? { level: mine.level, reason: mine.reason } : NOTHING,
        kids.map((kid) => ({ id: kid.id, name: kid.name, health: kid.node.health })),
        open,
      ),
    };
    out.set(row.id, node);
    return node;
  };
  for (const root of children.get(null) ?? []) fill(root);
  // Map order, as the rows came.
  return rows.flatMap((row) => {
    const node = out.get(row.id);
    return node ? [node] : [];
  });
}

export type HealthChange = { id: string; name: string; was: HealthLevel; now: HealthLevel };

/** Grey and green are both fine: a branch that starts new work, or finishes it, hasn't got better or worse. */
const severity = (level: HealthLevel) => Math.max(0, HEALTH_LEVELS.indexOf(level) - 1);

/**
 * "Compare with last week": the branches whose colour got better or worse between two days. A branch that didn't exist
 * on the earlier day isn't compared. Only red and amber count: moving between green and grey is neither.
 */
export function compareHealth(
  now: readonly { id: string; name: string; health: { level: HealthLevel }; existed?: boolean }[],
  before: readonly HistoryNode[],
) {
  const then = new Map(before.map((node) => [node.id, node]));
  const better: HealthChange[] = [];
  const worse: HealthChange[] = [];
  for (const node of now) {
    const was = then.get(node.id);
    if (!was?.existed || node.existed === false) continue;
    const change = { id: node.id, name: node.name, was: was.health.level, now: node.health.level };
    if (severity(change.now) < severity(change.was)) better.push(change);
    if (severity(change.now) > severity(change.was)) worse.push(change);
  }
  return { better, worse };
}
