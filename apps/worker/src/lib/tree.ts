import {
  type Actor,
  addDays,
  type BranchFacts,
  can,
  health,
  HEALTH_RULES,
  NO_FACTS,
  type ProjectNode,
  type ProjectPerson,
  type ProjectStatus,
  rollUpHealth,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";

type ProjectRow = {
  id: string;
  parent_id: string | null;
  owner_member_id: string | null;
  name: string;
  status: ProjectStatus;
  sort: number;
};

type TaskCountRow = {
  project_id: string;
  assignee_id: string | null;
  open: number;
  overdue: number;
  long_overdue: number;
  done: number;
  to_review: number;
  next_due: number | null;
  last_update: number | null;
};

type MemberRow = {
  id: string;
  name: string;
  role: string;
  status: string;
  ends_on: number | null;
};

type ActivityRow = { project_id: string; last: number | null; blocked: number };
type AccessRow = { project_id: string; member_id: string };

/**
 * Everything the map needs for one team, in six reads that each walk the team's rows once (or only the last 5 days of
 * comments and check-ins). Rolling up in the Worker reads far fewer rows than a recursive query from every project
 * (docs/plans/1.09.md).
 */
export async function loadTreeData(db: Db, teamId: string, timeZone: string, now: number) {
  const today = zonedDay(now, timeZone);
  const yesterday = addDays(today, -1);
  const quietSince = now - HEALTH_RULES.quietMs;
  const quietDay = zonedDay(quietSince, timeZone);
  const [projects, tasks, members, checkins, comments, access] = await Promise.all([
    db.all<ProjectRow>(sql`
      SELECT id, parent_id, owner_member_id, name, status, sort FROM projects
      WHERE team_id = ${teamId} AND archived_at IS NULL
      ORDER BY sort, name`),
    db.all<TaskCountRow>(sql`
      SELECT
        project_id,
        assignee_id,
        COUNT(*) FILTER (WHERE status <> 'done') AS open,
        COUNT(*) FILTER (WHERE status <> 'done' AND due_at < ${now}) AS overdue,
        COUNT(*) FILTER (WHERE status <> 'done' AND due_at < ${now - HEALTH_RULES.longOverdueMs}) AS long_overdue,
        COUNT(*) FILTER (WHERE status = 'done') AS done,
        COUNT(*) FILTER (WHERE status = 'submitted') AS to_review,
        MIN(due_at) FILTER (WHERE status <> 'done' AND due_at >= ${now}) AS next_due,
        MAX(updated_at) AS last_update
      FROM tasks
      WHERE team_id = ${teamId} AND archived_at IS NULL
      GROUP BY project_id, assignee_id`),
    db.all<MemberRow>(sql`
      SELECT id, name, role, status, ends_on FROM members WHERE team_id = ${teamId}`),
    db.all<ActivityRow>(sql`
      SELECT
        project_id,
        MAX(COALESCE(updated_at, created_at)) AS last,
        COUNT(*) FILTER (WHERE is_blocked AND day >= ${yesterday}) AS blocked
      FROM checkins
      WHERE team_id = ${teamId} AND day >= ${quietDay}
      GROUP BY project_id`),
    db.all<ActivityRow>(sql`
      SELECT t.project_id, MAX(c.created_at) AS last, 0 AS blocked
      FROM comments c CROSS JOIN tasks t ON t.id = c.task_id
      WHERE c.team_id = ${teamId} AND c.created_at >= ${quietSince}
      GROUP BY t.project_id`),
    db.all<AccessRow>(sql`
      SELECT project_id, member_id FROM project_access WHERE team_id = ${teamId}`),
  ]);
  // Someone counts as finishing soon until the end of the 7th day from today, in the team's time.
  const endingBy = zonedDaySpan(addDays(today, HEALTH_RULES.endingWithinDays), timeZone).end;
  return { projects, tasks, members, checkins, comments, access, now, endingBy };
}

export type TreeData = Awaited<ReturnType<typeof loadTreeData>>;

const latest = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.max(a, b);
const soonest = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);

type Built = ProjectNode & {
  /** Whether this member sees what's in this project itself, or only the projects under it. */
  seen: boolean;
  /** Everyone with open tasks or access here or below, for the "one person only" flag. */
  involved: Set<string>;
};

/**
 * The map for one member. Owners, admins and leads see the whole tree. Members see their own projects and the branches
 * above them, which count only what's in the member's projects (step 1.15: a member's map holds only their projects).
 * Guests see only their own projects, as roots.
 */
export function buildTree(data: TreeData, allowedIds: Set<string>, actor: Actor): ProjectNode[] {
  const byId = new Map(data.projects.map((row) => [row.id, row]));
  let rows = data.projects;
  if (!can(actor, "see_branches_above")) {
    rows = rows.filter((row) => allowedIds.has(row.id));
  } else if (!can(actor, "see_whole_map")) {
    const keep = new Set<string>();
    for (const id of allowedIds) {
      for (let row = byId.get(id); row && !keep.has(row.id);) {
        keep.add(row.id);
        row = row.parent_id === null ? undefined : byId.get(row.parent_id);
      }
    }
    rows = rows.filter((row) => keep.has(row.id));
  }
  // A guest's rows are all their own, so they see inside every one of them.
  const seesAll = can(actor, "see_whole_map");

  const people = new Map(data.members.map((member) => [member.id, member]));
  const active = (id: string | null) => (id ? people.get(id)?.status === "active" : false);
  const counts = group(data.tasks);
  const activity = new Map<string, { last: number | null; blocked: number }>();
  for (const row of [...data.checkins, ...data.comments]) {
    const was = activity.get(row.project_id) ?? { last: null, blocked: 0 };
    activity.set(row.project_id, {
      last: latest(was.last, row.last),
      blocked: was.blocked + row.blocked,
    });
  }
  const access = new Map<string, string[]>();
  for (const row of data.access) {
    const member = people.get(row.member_id);
    if (member?.status !== "active" || (member.role !== "lead" && member.role !== "member"))
      continue;
    access.set(row.project_id, [...(access.get(row.project_id) ?? []), row.member_id]);
  }

  const nodes = new Map<string, Built>(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        parentId: row.parent_id,
        name: row.name,
        status: row.status,
        sort: row.sort,
        open: 0,
        overdue: 0,
        done: 0,
        people: [],
        ownerMemberId: row.owner_member_id,
        ownerName: (row.owner_member_id && people.get(row.owner_member_id)?.name) ?? null,
        health: { level: "grey", reason: { kind: "nothing_open" }, from: null },
        nextDueAt: null,
        toReview: 0,
        onePersonOnly: false,
        canContribute: allowedIds.has(row.id),
        canManage: can(actor, "manage_projects", { projectId: row.id }),
        children: [],
        seen: seesAll || allowedIds.has(row.id),
        involved: new Set(),
      },
    ]),
  );
  const roots: Built[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId === null ? undefined : nodes.get(node.parentId);
    if (parent) {
      parent.children.push(node);
    } else {
      node.parentId = null;
      roots.push(node);
    }
  }

  const fill = (node: Built, above: string[]) => {
    // People in charge of this project or a branch above it, and anyone given access above it, work here too.
    const inherited = [
      ...above,
      ...(access.get(node.id) ?? []),
      ...(active(node.ownerMemberId) && node.ownerMemberId ? [node.ownerMemberId] : []),
    ];
    const team = new Map<string, ProjectPerson>();
    const add = (person: ProjectPerson) => {
      const open = (team.get(person.id)?.open ?? 0) + person.open;
      team.set(person.id, { ...person, open });
    };
    const facts: BranchFacts = { ...NO_FACTS, ending: [] };
    if (node.seen) {
      const own = activity.get(node.id);
      facts.blocked = own?.blocked ?? 0;
      facts.lastActivityAt = own?.last ?? null;
      for (const row of counts.get(node.id) ?? []) {
        facts.open += row.open;
        facts.overdue += row.overdue;
        facts.longOverdue += row.long_overdue;
        facts.lastActivityAt = latest(facts.lastActivityAt, row.last_update);
        node.done += row.done;
        node.toReview += row.to_review;
        node.nextDueAt = soonest(node.nextDueAt, row.next_due);
        const person = row.assignee_id ? people.get(row.assignee_id) : undefined;
        if (!person) continue;
        add({ id: person.id, name: person.name, open: row.open });
        if (row.open > 0) node.involved.add(person.id);
        const endsOn = person.ends_on;
        if (
          row.open > 0 &&
          person.status === "active" &&
          endsOn !== null &&
          endsOn >= data.now &&
          endsOn <= data.endingBy
        ) {
          facts.ending.push({ name: person.name, endsOn });
        }
      }
      inherited.forEach((id) => node.involved.add(id));
    }
    node.open = facts.open;
    node.overdue = facts.overdue;
    for (const child of node.children as Built[]) {
      fill(child, inherited);
      node.open += child.open;
      node.overdue += child.overdue;
      node.done += child.done;
      node.toReview += child.toReview;
      node.nextDueAt = soonest(node.nextDueAt, child.nextDueAt);
      child.people.forEach(add);
      child.involved.forEach((id) => node.involved.add(id));
    }
    node.people = [...team.values()].sort((a, b) => a.name.localeCompare(b.name));
    node.health = rollUpHealth(health(facts, data.now), node.children, node.open);
    node.onePersonOnly = node.seen && node.involved.size === 1;
  };
  for (const root of roots) fill(root, []);
  return roots.map(strip);
}

function group(rows: TaskCountRow[]) {
  const counts = new Map<string, TaskCountRow[]>();
  for (const row of rows) counts.set(row.project_id, [...(counts.get(row.project_id) ?? []), row]);
  return counts;
}

/** Drops the working fields, so the answer is exactly a `ProjectNode`. */
function strip(node: Built): ProjectNode {
  return {
    id: node.id,
    parentId: node.parentId,
    name: node.name,
    status: node.status,
    sort: node.sort,
    open: node.open,
    overdue: node.overdue,
    done: node.done,
    people: node.people,
    ownerMemberId: node.ownerMemberId,
    ownerName: node.ownerName,
    health: node.health,
    nextDueAt: node.nextDueAt,
    toReview: node.toReview,
    onePersonOnly: node.onePersonOnly,
    canContribute: node.canContribute,
    canManage: node.canManage,
    children: (node.children as Built[]).map(strip),
  };
}
