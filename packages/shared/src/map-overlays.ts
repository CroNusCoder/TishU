import { z } from "zod";
import { GOAL_STATUSES, type GoalStatus } from "./goals";

/**
 * Step 3.06: overlays on the project map, one at a time, on top of the health colours. The rules are here, DOM-free,
 * so the Worker and the tests use the same ones; the Worker only gathers the rows.
 */
export const MAP_OVERLAYS = ["guides", "ending", "workload", "goals"] as const;
export type MapOverlay = (typeof MAP_OVERLAYS)[number];

export const OVERLAY_LABELS: Record<MapOverlay, string> = {
  guides: "Guides",
  ending: "Ending soon",
  workload: "Workload",
  goals: "Goals",
};

/** The one-line legend under the switch. */
export const OVERLAY_LEGENDS: Record<MapOverlay, string> = {
  guides: "Marked: open tasks here, and no guide for this project or the ones above it.",
  ending: "Marked: someone with open tasks here leaves within 14 days.",
  workload: "Marked: one person holds more than half the open tasks in this branch.",
  goals: "Tinted: projects linked to this quarter’s goals, by how each goal is doing.",
};

/** Someone counts as ending soon until the end of the 14th day from today, in the team's time. */
export const ENDING_SOON_DAYS = 14;
/** A branch needs at least this many open tasks before one person holding most of them is worth marking. */
export const WORKLOAD_MIN_OPEN = 2;

const projectRef = z.object({ id: z.string(), name: z.string() });

export const mapOverlaysResponseSchema = z.object({
  guides: z.object({
    /** Projects with open tasks of their own and no guide here or above (as a task would find it). */
    missing: z.array(projectRef.extend({ open: z.number() })),
  }),
  ending: z.array(
    z.object({
      memberId: z.string(),
      name: z.string(),
      /** Their last day, as epoch ms (the members table's `ends_on`). */
      endsOn: z.number(),
      /** Projects where they hold open tasks, with how many. */
      projects: z.array(projectRef.extend({ open: z.number() })),
    }),
  ),
  workload: z.object({
    people: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        open: z.number(),
        dueThisWeek: z.number(),
      }),
    ),
    /** Branches where one person holds more than half the open tasks (this project and those under it). */
    heavy: z.array(
      projectRef.extend({
        memberId: z.string(),
        personName: z.string(),
        held: z.number(),
        open: z.number(),
      }),
    ),
  }),
  goals: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      status: z.enum(GOAL_STATUSES),
      projects: z.array(projectRef),
    }),
  ),
});
export type MapOverlaysResponse = z.infer<typeof mapOverlaysResponseSchema>;

export type OverlayProject = { id: string; parentId: string | null; name: string };

/**
 * Projects with open tasks of their own and no guide that a task there would find: the project's own, or the nearest
 * project above it with one. Like on a task, the search stops at the first project this member can't see.
 */
export function guidesMissing({
  projects,
  visible,
  withGuide,
  openByProject,
}: {
  projects: readonly OverlayProject[];
  visible: ReadonlySet<string>;
  withGuide: ReadonlySet<string>;
  openByProject: ReadonlyMap<string, number>;
}) {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const found = (id: string) => {
    for (let at = byId.get(id), depth = 0; at && depth < 64; depth += 1) {
      if (!visible.has(at.id)) return false;
      if (withGuide.has(at.id)) return true;
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
    return false;
  };
  return projects
    .filter((p) => visible.has(p.id) && (openByProject.get(p.id) ?? 0) > 0 && !found(p.id))
    .map((p) => ({ id: p.id, name: p.name, open: openByProject.get(p.id) ?? 0 }));
}

export type OpenCount = { projectId: string; memberId: string | null; open: number };

/**
 * Branches where one person holds more than half the open tasks of the project and everything under it that this member
 * can see. Unassigned tasks count toward the total and toward no one.
 */
export function heavyBranches({
  projects,
  visible,
  counts,
  names,
}: {
  projects: readonly OverlayProject[];
  visible: ReadonlySet<string>;
  counts: readonly OpenCount[];
  names: ReadonlyMap<string, string>;
}) {
  const shown = projects.filter((project) => visible.has(project.id));
  const children = new Map<string, string[]>();
  for (const project of shown) {
    if (project.parentId === null) continue;
    children.set(project.parentId, [...(children.get(project.parentId) ?? []), project.id]);
  }
  const own = new Map<string, OpenCount[]>();
  for (const row of counts) {
    if (!visible.has(row.projectId) || row.open <= 0) continue;
    own.set(row.projectId, [...(own.get(row.projectId) ?? []), row]);
  }
  const totals = new Map<string, { open: number; byPerson: Map<string, number> }>();
  const total = (id: string, depth = 0): { open: number; byPerson: Map<string, number> } => {
    const known = totals.get(id);
    if (known) return known;
    const sum = { open: 0, byPerson: new Map<string, number>() };
    const add = (memberId: string | null, open: number) => {
      sum.open += open;
      if (memberId) sum.byPerson.set(memberId, (sum.byPerson.get(memberId) ?? 0) + open);
    };
    for (const row of own.get(id) ?? []) add(row.memberId, row.open);
    if (depth < 64) {
      for (const child of children.get(id) ?? []) {
        const below = total(child, depth + 1);
        sum.open += below.open;
        for (const [memberId, open] of below.byPerson) {
          sum.byPerson.set(memberId, (sum.byPerson.get(memberId) ?? 0) + open);
        }
      }
    }
    totals.set(id, sum);
    return sum;
  };
  const heavy: MapOverlaysResponse["workload"]["heavy"] = [];
  for (const project of shown) {
    const { open, byPerson } = total(project.id);
    if (open < WORKLOAD_MIN_OPEN) continue;
    for (const [memberId, held] of byPerson) {
      const personName = names.get(memberId);
      if (held * 2 > open && personName) {
        heavy.push({ id: project.id, name: project.name, memberId, personName, held, open });
      }
    }
  }
  return heavy;
}

/** "Ends in 3 days", "Ends tomorrow", "Ends today", counted in team days. */
export function endsInText(days: number) {
  if (days <= 0) return "Ends today";
  if (days === 1) return "Ends tomorrow";
  return `Ends in ${days} days`;
}

export const GOAL_TONES: Record<GoalStatus, "ok" | "warn" | "done" | "none"> = {
  on_track: "ok",
  at_risk: "warn",
  done: "done",
  dropped: "none",
};
