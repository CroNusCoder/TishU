import {
  dueBucket,
  formatDue,
  formatIstWeekdayDay,
  type ProjectNode,
  type ProjectPerson,
  type ProjectStatus,
  type TaskSummary,
} from "@tishu/shared";
import dagre from "@dagrejs/dagre";

export const STATUS_LABELS: Record<ProjectStatus, string> = {
  live: "Live",
  building: "Building",
  planned: "Planned",
};

export const STATUS_PILL: Record<ProjectStatus, string> = {
  live: "bg-ok-soft text-ok",
  building: "bg-accent text-link",
  planned: "bg-muted text-secondary-foreground",
};

export type NextTone = "overdue" | "today" | "later" | "none";

export const NEXT_TEXT: Record<NextTone, string> = {
  overdue: "text-danger",
  today: "text-warn",
  later: "text-muted-foreground",
  none: "text-muted-foreground",
};

export type BranchSummary = {
  /** Everyone with a task in this project or under it. */
  people: ProjectPerson[];
  /** Empty for a project this member isn't on: its tasks stay private. */
  tasks: TaskSummary[];
  next: { text: string; tone: NextTone };
};

/** Every project in the tree, parents before children. */
export function flatten(roots: ProjectNode[], depth = 0): (ProjectNode & { depth: number })[] {
  return roots.flatMap((node) => [{ ...node, depth }, ...flatten(node.children, depth + 1)]);
}

export function branchIds(node: ProjectNode): string[] {
  return [node.id, ...node.children.flatMap(branchIds)];
}

/** "Next: MCQs · today, 9 PM", from the soonest open task. Done tasks don't count. */
function nextLine(tasks: TaskSummary[], now: number): BranchSummary["next"] {
  const soonest = tasks
    .filter((task) => task.status !== "done" && task.dueAt !== null)
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0))[0];
  if (!soonest || soonest.dueAt === null) {
    const open = tasks.filter((task) => task.status !== "done");
    return { text: open.length > 0 ? `${open.length} open` : "Nothing open", tone: "none" };
  }
  const bucket = dueBucket(soonest.dueAt, now);
  if (bucket === "overdue") return { text: `Overdue: ${soonest.title}`, tone: "overdue" };
  if (bucket === "today") {
    return { text: `Next: ${soonest.title} · ${formatDue(soonest.dueAt, now)}`, tone: "today" };
  }
  return {
    text: `Next: ${soonest.title} · ${formatIstWeekdayDay(soonest.dueAt)}`,
    tone: "later",
  };
}

/** A project this member isn't on: only the counts, as a task's title would give away what's inside. */
function countsLine({ open, overdue }: ProjectNode): BranchSummary["next"] {
  if (open === 0) return { text: "Nothing open", tone: "none" };
  if (overdue === 0) return { text: `${open} open`, tone: "none" };
  return { text: `${open} open · ${overdue} overdue`, tone: "overdue" };
}

/** Access covers everything under a project, so only the projects above someone's own can have their work further down. */
export const hasAccessBelow = (node: ProjectNode): boolean =>
  node.children.some((child) => child.canContribute || hasAccessBelow(child));

export const notOnProjectText = (node: ProjectNode) =>
  hasAccessBelow(node)
    ? "You’re on part of this. Open your project to see its tasks."
    : "You’re not on this project. Ask an admin to add you.";

/** The top of the tree, and the way down to this member's own projects. */
export function openAtFirst(roots: ProjectNode[]) {
  return new Set([
    ...roots.map((root) => root.id),
    ...flatten(roots)
      .filter((node) => !node.canContribute && hasAccessBelow(node))
      .map((node) => node.id),
  ]);
}

/** What each project's box shows, rolled up through its branch. */
export function summarise(roots: ProjectNode[], tasks: TaskSummary[], now: number) {
  const byProject = new Map<string, TaskSummary[]>();
  for (const task of tasks) {
    byProject.set(task.projectId, [...(byProject.get(task.projectId) ?? []), task]);
  }

  const summaries = new Map<string, BranchSummary>();
  for (const node of flatten(roots)) {
    if (!node.canContribute) {
      summaries.set(node.id, { people: node.people, tasks: [], next: countsLine(node) });
      continue;
    }
    const inBranch = branchIds(node).flatMap((id) => byProject.get(id) ?? []);
    summaries.set(node.id, {
      people: node.people,
      tasks: inBranch,
      next: nextLine(inBranch, now),
    });
  }
  return summaries;
}

export const peopleLine = (people: { name: string }[]) =>
  people.length === 0
    ? "No one yet"
    : people
        .slice(0, 3)
        .map((person) => person.name.split(/\s+/)[0])
        .join(", ") + (people.length > 3 ? ` +${people.length - 3}` : "");

/** The names above a project, from the top down. */
export function ancestors(roots: ProjectNode[], id: string): string[] {
  const walk = (nodes: ProjectNode[], path: string[]): string[] | null => {
    for (const node of nodes) {
      if (node.id === id) return path;
      const found = walk(node.children, [...path, node.name]);
      if (found) return found;
    }
    return null;
  };
  return walk(roots, []) ?? [];
}

export const BOX = { width: 216, height: 104, rootWidth: 176, rootHeight: 104 };

/** Lays the tree out left to right with dagre. Siblings stay in their saved order, top to bottom. */
export function layout(roots: ProjectNode[]) {
  const graph = new dagre.graphlib.Graph();
  graph.setGraph({ rankdir: "LR", ranksep: 48, nodesep: 14, marginx: 8, marginy: 8 });
  graph.setDefaultEdgeLabel(() => ({}));

  const nodes = flatten(roots);
  for (const node of nodes) {
    const isRoot = node.depth === 0;
    graph.setNode(node.id, {
      width: isRoot ? BOX.rootWidth : BOX.width,
      height: isRoot ? BOX.rootHeight : BOX.height,
    });
  }
  const edges: { id: string; source: string; target: string }[] = [];
  for (const node of nodes) {
    for (const child of node.children) {
      graph.setEdge(node.id, child.id);
      edges.push({ id: `${node.id}-${child.id}`, source: node.id, target: child.id });
    }
  }
  dagre.layout(graph);

  // Left to right, dagre stacks siblings bottom to top. Flipped, the first one is at the top.
  const bottom = Math.max(
    0,
    ...nodes.map((node) => {
      const placed = graph.node(node.id);
      return placed.y + placed.height / 2;
    }),
  );
  return {
    nodes: nodes.map((node) => {
      const placed = graph.node(node.id);
      return { node, x: placed.x - placed.width / 2, y: bottom - placed.y - placed.height / 2 };
    }),
    edges,
  };
}

/** The siblings' ids in their new order, after a box is dragged, or `null` if the order didn't change. */
export function orderAfterDrag(
  siblings: { id: string }[],
  draggedId: string,
  y: (id: string) => number,
) {
  const before = siblings.map((sibling) => sibling.id);
  const after = [...before].sort((a, b) => y(a) - y(b));
  if (!after.includes(draggedId) || after.every((id, index) => id === before[index])) return null;
  return after;
}

export function siblingsOf(roots: ProjectNode[], id: string): ProjectNode[] {
  if (roots.some((node) => node.id === id)) return roots;
  for (const node of flatten(roots)) {
    if (node.children.some((child) => child.id === id)) return node.children;
  }
  return [];
}
