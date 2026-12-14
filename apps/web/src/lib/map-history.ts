import {
  addDays,
  COMPARE_DAYS,
  compareHealth,
  formatZonedWeekdayDay,
  type HealthChange,
  type HistoryNode,
  MAP_HISTORY_DAYS,
  type ProjectNode,
} from "@tishu/shared";
import type { OverlayMark } from "@/lib/map-overlays";

// Step 3.07: the laptop map on a past day. Kept free of React so it can be tested on its own.

/** The days the slider offers: the oldest snapshot (at most 180 days back) up to today. */
export function sliderDays(oldestDay: string | null, today: string): string[] {
  if (oldestDay === null || oldestDay >= today) return [today];
  const from =
    oldestDay < addDays(today, -MAP_HISTORY_DAYS) ? addDays(today, -MAP_HISTORY_DAYS) : oldestDay;
  const days: string[] = [];
  for (let day = from; day <= today; day = addDays(day, 1)) days.push(day);
  return days;
}

/** `Mon 14 Dec` for a calendar date. The date is already the team's, so no timezone moves it. */
export function dayLabel(day: string) {
  return formatZonedWeekdayDay(Date.parse(`${day}T12:00:00Z`), "UTC");
}

export type PastProject = ProjectNode & { missing?: boolean };

/**
 * Today's tree with a past day's numbers and colours. Projects that had no snapshot that day are marked `missing`, and
 * the map greys them. People, owners and deadlines stay as they are today; the map only shows counts on a past day.
 */
export function treeOnDay(roots: ProjectNode[], nodes: readonly HistoryNode[]): PastProject[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const swap = (node: ProjectNode): PastProject => {
    const past = byId.get(node.id);
    return {
      ...node,
      open: past?.open ?? 0,
      overdue: past?.overdue ?? 0,
      done: past?.done ?? 0,
      health: past?.health ?? { level: "grey", reason: { kind: "nothing_open" }, from: null },
      missing: !past?.existed,
      children: node.children.map(swap),
    };
  };
  return roots.map(swap);
}

const flat = (roots: PastProject[]): PastProject[] =>
  roots.flatMap((node) => [node, ...flat(node.children)]);

/** The branches that changed colour since the week before, worst news first. */
export function weekChanges(shown: PastProject[], before: readonly HistoryNode[]) {
  return compareHealth(
    flat(shown).map((node) => ({
      id: node.id,
      name: node.name,
      health: node.health,
      existed: !node.missing,
    })),
    before,
  );
}

export function compareMarks(changes: { better: HealthChange[]; worse: HealthChange[] }) {
  const marks = new Map<string, OverlayMark>();
  for (const change of changes.worse) {
    marks.set(change.id, { text: "Worse than a week before", tone: "bg-danger-soft text-danger" });
  }
  for (const change of changes.better) {
    marks.set(change.id, { text: "Better than a week before", tone: "bg-ok-soft text-ok" });
  }
  return marks;
}

/** One line under the slider: what changed in the week before the day shown. */
export function changesText(
  changes: { better: HealthChange[]; worse: HealthChange[] },
  day: string,
) {
  const since = dayLabel(addDays(day, -COMPARE_DAYS));
  const names = (list: HealthChange[]) => list.map((change) => change.name).join(", ");
  if (changes.worse.length === 0 && changes.better.length === 0) {
    return `No branch changed colour since ${since}.`;
  }
  const parts = [];
  if (changes.worse.length > 0) parts.push(`Worse since ${since}: ${names(changes.worse)}.`);
  if (changes.better.length > 0) {
    parts.push(
      changes.worse.length > 0
        ? `Better: ${names(changes.better)}.`
        : `Better since ${since}: ${names(changes.better)}.`,
    );
  }
  return parts.join(" ");
}
