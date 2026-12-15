import {
  DEFAULT_TIME_ZONE,
  DEFAULT_WORKING_DAYS,
  slugFromName,
  taskPrefixFromSlug,
  zonedDay,
} from "@tishu/shared";
import { monotonicFactory } from "ulid";
import { insert } from "./bootstrap";

// Step 5.09: synthetic teams for the scale check. Each is a team of 10 people with a year of work: projects, tasks
// with checklists, comments and skills, daily check-ins, notifications, the activity log and the map's daily history.
// Names, addresses and text are made up and say so. `scripts/seed-scale.ts` writes them to the local database, or to a
// file for staging; `test/scale.test.ts` loads one team to measure rows read per request.

const DAY = 24 * 60 * 60 * 1000;

/** How much a synthetic team holds. The defaults are one busy year; tests can ask for less. */
export interface ScaleShape {
  people: number;
  projects: number;
  /** Tasks made over the year. */
  tasks: number;
  days: number;
}

export const YEAR_SHAPE: ScaleShape = { people: 10, projects: 12, tasks: 1500, days: 365 };

/** Rows a team of this shape adds, by table, so the report can say what fills the database. */
export type ScaleCounts = Record<string, number>;

/** A small, seeded random generator, so the same seed gives the same team every time. */
function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "landing",
  "pricing",
  "onboarding",
  "invoice",
  "contest",
  "lesson",
  "survey",
  "newsletter",
  "dashboard",
  "export",
  "signup",
  "billing",
  "report",
  "workshop",
  "partner",
  "campaign",
  "feedback",
  "release",
  "tutorial",
  "checklist",
];
const VERBS = [
  "Draft",
  "Fix",
  "Review",
  "Write",
  "Test",
  "Plan",
  "Design",
  "Update",
  "Ship",
  "Check",
];
const SKILLS = ["Writing", "Design", "React", "SQL", "Research", "Video", "Sales", "Testing"];

/** The id of synthetic team `index` (1-based), padded so they sort in order. */
export const scaleTeamName = (index: number) => `Scale Team ${String(index).padStart(3, "0")}`;
export const scaleEmail = (index: number, person: number) =>
  `scale-${String(index).padStart(3, "0")}-${String(person).padStart(2, "0")}@example.test`;

/**
 * One synthetic team, as SQL statements, ending `now`. Every row belongs to the new team; nothing is deleted. Returns
 * the statements, the team's id, its owner's and one member's ids, and the row counts by table.
 */
export function buildScaleTeam(index: number, now: number, shape: ScaleShape = YEAR_SHAPE) {
  const ulid = monotonicFactory();
  const rand = random(index * 7919 + 17);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)] as T;
  const statements: string[] = [];
  const counts: ScaleCounts = {};
  const start = now - shape.days * DAY;
  // Every id is made at the moment the row was, so ids keep time order like real ones.
  const add = (table: string, row: Record<string, string | number | null>) => {
    statements.push(insert(table, row));
    counts[table] = (counts[table] ?? 0) + 1;
  };

  const name = scaleTeamName(index);
  const slug = `${slugFromName(name)}-${index}`;
  const teamId = ulid(start);
  add("teams", {
    id: teamId,
    name,
    slug,
    task_prefix: taskPrefixFromSlug(slug),
    timezone: DEFAULT_TIME_ZONE,
    working_days: JSON.stringify(DEFAULT_WORKING_DAYS),
    plan: "team",
    changed_at: now,
    created_at: start,
  });

  // An owner, an admin, two leads and the rest members, every one active.
  const people: string[] = [];
  for (let p = 1; p <= shape.people; p++) {
    const role = p === 1 ? "owner" : p === 2 ? "admin" : p <= 4 ? "lead" : "member";
    const id = ulid(start);
    people.push(id);
    add("members", {
      id,
      team_id: teamId,
      name: `Sample Person ${String(index).padStart(3, "0")}-${p}`,
      email: scaleEmail(index, p),
      role,
      status: "active",
      created_at: start,
    });
  }
  const owner = people[0] as string;
  const workers = people.slice(4);

  // Two top-level products, each with branches under it.
  const projects: string[] = [];
  for (let p = 0; p < shape.projects; p++) {
    const id = ulid(start);
    const parent = p < 2 ? null : (projects[p % 2] ?? null);
    projects.push(id);
    add("projects", {
      id,
      team_id: teamId,
      parent_id: parent,
      name: p < 2 ? `Product ${p + 1}` : `Area ${p - 1}`,
      status: pick(["live", "building", "planned"] as const),
      owner_member_id: p < 2 ? null : (people[2 + (p % 2)] ?? null),
      sort: p,
      created_at: start,
    });
  }
  const branches = projects.slice(2);
  // Each member works in two or three branches, and their tasks are in those.
  const branchesOf = new Map<string, string[]>();
  workers.forEach((memberId, i) => {
    const own: string[] = [];
    for (let b = 0; b < 2 + (i % 2); b++) {
      const projectId = branches[(i + b * 3) % branches.length] as string;
      own.push(projectId);
      add("project_access", { team_id: teamId, member_id: memberId, project_id: projectId });
    }
    branchesOf.set(memberId, own);
  });

  const skillIds = SKILLS.map((skill) => {
    const id = ulid(start);
    add("skills", {
      id,
      team_id: teamId,
      name: skill,
      name_key: skill.toLowerCase(),
      created_by: owner,
      created_at: start,
    });
    return id;
  });

  // Tasks spread over the year. Most of what is more than two weeks old is done, a few stay open and overdue (as on a
  // real team), and the newer the task, the likelier it is still open: about 6 open tasks a person at any time.
  for (let n = 1; n <= shape.tasks; n++) {
    const createdAt = start + Math.floor(((n - 0.5) / shape.tasks) * shape.days * DAY);
    const age = now - createdAt;
    const assignee = pick(workers);
    const id = ulid(createdAt);
    const dueAt = createdAt + (2 + Math.floor(rand() * 12)) * DAY;
    const doneChance = age > 14 * DAY ? 0.98 : age > 7 * DAY ? 0.6 : 0.2;
    const status =
      rand() < doneChance
        ? "done"
        : pick(["todo", "todo", "doing", "submitted", "changes_requested"] as const);
    const doneAt =
      status === "done" ? Math.min(now, dueAt - DAY + Math.floor(rand() * 3 * DAY)) : null;
    add("tasks", {
      id,
      team_id: teamId,
      number: n,
      project_id: pick(branchesOf.get(assignee) ?? branches),
      title: `${pick(VERBS)} the ${pick(WORDS)} ${pick(WORDS)} (sample ${n})`,
      details: `Sample details for task ${n}. ${pick(WORDS)} and ${pick(WORDS)}.`,
      assignee_id: assignee,
      reviewer_id: people[2 + (n % 2)] ?? null,
      created_by: people[n % 4] ?? owner,
      status,
      priority: pick(["low", "normal", "normal", "high"] as const),
      due_at: dueAt,
      done_at: doneAt,
      accepted_first_time: status === "done" ? (rand() < 0.8 ? 1 : 0) : null,
      created_at: createdAt,
      updated_at: doneAt ?? createdAt,
    });
    add("task_skills", { team_id: teamId, task_id: id, skill_id: pick(skillIds) });
    for (let c = 0; c < 2; c++) {
      add("checklist_items", {
        id: ulid(createdAt),
        team_id: teamId,
        task_id: id,
        label: `Sample step ${c + 1}`,
        done: status === "done" ? 1 : 0,
        sort: c,
      });
      const at = Math.min(now, createdAt + (c + 1) * 6 * 60 * 60 * 1000);
      add("comments", {
        id: ulid(at),
        team_id: teamId,
        task_id: id,
        author_id: c === 0 ? assignee : (people[2 + (n % 2)] ?? owner),
        body: `Sample comment ${c + 1} on the ${pick(WORDS)}.`,
        created_at: at,
      });
    }
    for (const action of ["task.created", "task.submitted", "task.reviewed"]) {
      add("audit_log", {
        id: ulid(createdAt),
        team_id: teamId,
        actor_id: assignee,
        source: "web",
        action,
        target_kind: "task",
        target_id: id,
        at: createdAt,
      });
    }
    // The assignee hears about it, and the reviewer when it's handed in.
    for (const memberId of [assignee, people[2 + (n % 2)] ?? owner]) {
      add("notifications", {
        id: ulid(createdAt),
        team_id: teamId,
        member_id: memberId,
        kind: "assigned",
        title: `Sample notification for task ${n}`,
        link: `/tasks/${id}`,
        read_at: age > 7 * DAY ? createdAt + DAY : null,
        created_at: createdAt,
      });
    }
  }

  // A check-in from each member on each working day (Monday to Friday here), and the map's history every day.
  for (let d = shape.days; d >= 1; d--) {
    const at = now - d * DAY;
    const day = zonedDay(at, DEFAULT_TIME_ZONE);
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      for (const memberId of workers) {
        add("checkins", {
          id: ulid(at),
          team_id: teamId,
          member_id: memberId,
          project_id: pick(branchesOf.get(memberId) ?? branches),
          day,
          done: `Sample: worked on the ${pick(WORDS)}.`,
          next: `Sample: next, the ${pick(WORDS)}.`,
          is_blocked: rand() < 0.05 ? 1 : 0,
          created_at: at,
          updated_at: at,
        });
      }
    }
    for (const projectId of projects) {
      add("map_snapshots", {
        team_id: teamId,
        day,
        project_id: projectId,
        open: Math.floor(rand() * 8),
        overdue: Math.floor(rand() * 2),
        done: Math.floor(rand() * 20),
        health: "grey",
        reason: JSON.stringify({ kind: "nothing_open" }),
      });
    }
  }

  // Search, for this team's rows only (the same shape as SEARCH_BACKFILL).
  const quoted = `'${teamId}'`;
  statements.push(
    `INSERT INTO search_index (kind, ref_id, team_id, project_id, text) SELECT 'task', id, team_id, project_id, title || ' ' || COALESCE(details, '') FROM tasks WHERE team_id = ${quoted};`,
    `INSERT INTO search_index (kind, ref_id, team_id, project_id, text) SELECT 'comment', c.id, c.team_id, t.project_id, c.body FROM comments c JOIN tasks t ON t.id = c.task_id WHERE c.team_id = ${quoted};`,
    `INSERT INTO search_index (kind, ref_id, team_id, project_id, text) SELECT 'checkin', id, team_id, project_id, COALESCE(done, '') || ' ' || COALESCE(next, '') FROM checkins WHERE team_id = ${quoted};`,
    `UPDATE teams SET task_seq = ${shape.tasks} WHERE id = ${quoted};`,
  );

  return { statements, teamId, ownerId: owner, memberId: workers[0] as string, counts };
}
