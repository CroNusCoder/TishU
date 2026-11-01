import {
  dueBucket,
  formatDue,
  formatIstWeekdayDay,
  type ProjectNode,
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

export type PersonLoad = { name: string; open: number };

export type BranchSummary = {
  /** Everyone with a task in this project or under it. */
  people: PersonLoad[];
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

/** What each project's box shows, rolled up through its branch. */
export function summarise(roots: ProjectNode[], tasks: TaskSummary[], now: number) {
  const byProject = new Map<string, TaskSummary[]>();
  for (const task of tasks) {
    byProject.set(task.projectId, [...(byProject.get(task.projectId) ?? []), task]);
  }

  const summaries = new Map<string, BranchSummary>();
  for (const node of flatten(roots)) {
    const inBranch = branchIds(node).flatMap((id) => byProject.get(id) ?? []);
    const people = new Map<string, number>();
    for (const task of inBranch) {
      if (!task.assigneeName) continue;
      people.set(
        task.assigneeName,
        (people.get(task.assigneeName) ?? 0) + (task.status === "done" ? 0 : 1),
      );
    }
    summaries.set(node.id, {
      people: [...people].map(([name, open]) => ({ name, open })),
      tasks: inBranch,
      next: nextLine(inBranch, now),
    });
  }
  return summaries;
}

export const peopleLine = (people: PersonLoad[]) =>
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
