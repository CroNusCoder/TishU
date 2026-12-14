import {
  can,
  DECISION_EDIT_WINDOW_MS,
  type Decision,
  type DecisionResponse,
  type DecisionsResponse,
  decisionSearchText,
  decisionsQuerySchema,
  editDecisionRequestSchema,
  idSchema,
  isDecisionEditable,
  MAX_DECISIONS_LISTED,
  recordDecisionRequestSchema,
  taskKey,
} from "@tishu/shared";
import { and, desc, eq, inArray, isNull, or, type SQL, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { inIds } from "../auth/access";
import { actorFor, ensure, requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, decisions, members, projects, tasks } from "../db/schema";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { addToSearch, removeFromSearch } from "../search";
import { auditSource, type AppEnv, type AuthContext } from "../types";

// Step 3.04: the decision log. Everyone in the team reads the decisions about the work they can see; owners and admins
// record them anywhere, leads in their own branches. A decision is corrected in its first 24 hours and never after:
// a newer decision replaces it, and both stay, linked.

export const decisionRoutes = new Hono<AppEnv>();
decisionRoutes.use("*", requireCan("see_decisions"));

type Row = typeof decisions.$inferSelect;

/** Decisions this reader may see: the team's own, and those in projects they can open. */
const visibleTo = (teamId: string, allowed: string[]) =>
  and(
    eq(decisions.teamId, teamId),
    or(isNull(decisions.projectId), inIds(decisions.projectId, allowed)),
  );

async function findDecision(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await db
    .select()
    .from(decisions)
    .where(and(eq(decisions.id, id.data), visibleTo(auth.team.id, await auth.allowedProjectIds())));
  if (!row) throw apiError(404, "not_found");
  return row;
}

/** The decisions as this reader sees them: a linked decision they can't see is never named. */
async function viewOf(db: Db, auth: AuthContext, rows: Row[]): Promise<Decision[]> {
  if (rows.length === 0) return [];
  const teamId = auth.team.id;
  const ids = rows.map((row) => row.id);
  const memberIds = [...new Set(rows.flatMap((row) => [row.decidedBy, row.createdBy]))];
  const projectIds = [...new Set(rows.flatMap((row) => (row.projectId ? [row.projectId] : [])))];
  const taskIds = [...new Set(rows.flatMap((row) => (row.taskId ? [row.taskId] : [])))];
  const olderIds = [
    ...new Set(rows.flatMap((row) => (row.supersedesId ? [row.supersedesId] : []))),
  ];
  const [allowed, actor] = await Promise.all([auth.allowedProjectIds(), actorFor(auth)]);
  const [people, projectRows, taskRows, older, newer] = await Promise.all([
    db
      .select({ id: members.id, name: members.name })
      .from(members)
      .where(and(eq(members.teamId, teamId), inArray(members.id, memberIds))),
    projectIds.length === 0
      ? []
      : db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(and(eq(projects.teamId, teamId), inArray(projects.id, projectIds))),
    taskIds.length === 0
      ? []
      : db
          .select({ id: tasks.id, title: tasks.title, number: tasks.number })
          .from(tasks)
          .where(
            and(
              eq(tasks.teamId, teamId),
              inArray(tasks.id, taskIds),
              isNull(tasks.archivedAt),
              inIds(tasks.projectId, allowed),
            ),
          ),
    olderIds.length === 0
      ? []
      : db
          .select({ id: decisions.id, title: decisions.title })
          .from(decisions)
          .where(and(inArray(decisions.id, olderIds), visibleTo(teamId, allowed))),
    db
      .select({
        id: decisions.id,
        title: decisions.title,
        supersedesId: decisions.supersedesId,
        visible: sql<number>`(${decisions.projectId} IS NULL OR ${inIds(decisions.projectId, allowed)})`,
      })
      .from(decisions)
      .where(and(eq(decisions.teamId, teamId), inArray(decisions.supersedesId, ids))),
  ]);
  const names = new Map(people.map((person) => [person.id, person.name]));
  const projectNames = new Map(projectRows.map((project) => [project.id, project.name]));
  const taskOf = new Map(taskRows.map((task) => [task.id, task]));
  const olderOf = new Map(older.map((row) => [row.id, row]));
  const newerOf = new Map(newer.map((row) => [row.supersedesId, row]));
  const now = Date.now();
  return rows.map((row) => {
    const task = row.taskId ? taskOf.get(row.taskId) : undefined;
    const projectName = row.projectId ? projectNames.get(row.projectId) : undefined;
    const replacedBy = newerOf.get(row.id);
    const older = row.supersedesId ? olderOf.get(row.supersedesId) : undefined;
    const mayRecord = can(actor, "record_decision", { projectId: row.projectId });
    return {
      id: row.id,
      title: row.title,
      decisionMd: row.decisionMd,
      whyMd: row.whyMd,
      decidedBy: { id: row.decidedBy, name: names.get(row.decidedBy) ?? "Someone who has left" },
      decidedOn: row.decidedOn,
      project: row.projectId && projectName ? { id: row.projectId, name: projectName } : null,
      task: task
        ? { id: task.id, key: taskKey(auth.team.taskPrefix, task.number ?? 0), title: task.title }
        : null,
      supersedes: older ? { id: older.id, title: older.title } : null,
      supersededBy:
        replacedBy && replacedBy.visible ? { id: replacedBy.id, title: replacedBy.title } : null,
      superseded: replacedBy !== undefined,
      createdByName: names.get(row.createdBy) ?? "Someone who has left",
      createdAt: row.createdAt,
      editableUntil: row.createdAt + DECISION_EDIT_WINDOW_MS,
      canEdit: mayRecord && isDecisionEditable(row.createdAt, now),
      canSupersede: mayRecord && replacedBy === undefined,
    };
  });
}

async function oneDecision(db: Db, auth: AuthContext, id: string) {
  const row = await findDecision(db, auth, id);
  const [decision] = await viewOf(db, auth, [row]);
  if (!decision) throw apiError(404, "not_found");
  return decision;
}

/** Whoever decided is someone in this team, past or present, who isn't a guest. */
async function checkDecidedBy(db: Db, teamId: string, memberId: string) {
  const [person] = await db
    .select({ role: members.role })
    .from(members)
    .where(and(eq(members.teamId, teamId), eq(members.id, memberId)));
  if (!person || person.role === "guest") throw apiError(400, "bad_request");
}

/** A project they can open and that isn't archived. One they can't open is the same 404 as one that doesn't exist. */
async function checkProject(db: Db, auth: AuthContext, projectId: string) {
  if (!(await auth.allowedProjectIds()).includes(projectId)) throw apiError(404, "not_found");
  const [project] = await db
    .select({ archivedAt: projects.archivedAt })
    .from(projects)
    .where(and(eq(projects.teamId, auth.team.id), eq(projects.id, projectId)));
  if (!project) throw apiError(404, "not_found");
  if (project.archivedAt !== null) throw apiError(400, "bad_request");
}

/** A live task they can open. Its decision belongs to its project. */
async function checkTask(db: Db, auth: AuthContext, taskId: string, projectId: string | null) {
  const [task] = await db
    .select({ projectId: tasks.projectId })
    .from(tasks)
    .where(and(eq(tasks.teamId, auth.team.id), eq(tasks.id, taskId), isNull(tasks.archivedAt)));
  if (!task || !(await auth.allowedProjectIds()).includes(task.projectId)) {
    throw apiError(404, "not_found");
  }
  if (task.projectId !== projectId) throw apiError(400, "bad_request");
}

const audit = (db: Db, auth: AuthContext, action: string, decisionId: string, now: number) =>
  db.insert(auditLog).values({
    id: ulid(now),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action,
    targetKind: "decision",
    targetId: decisionId,
    at: now,
  });

const searchEntry = (
  db: Db,
  teamId: string,
  decision: {
    id: string;
    projectId: string | null;
    title: string;
    decisionMd: string;
    whyMd: string;
  },
) =>
  addToSearch(db, {
    kind: "decision",
    refId: decision.id,
    teamId,
    projectId: decision.projectId,
    text: decisionSearchText(decision),
  });

const isUniqueClash = (error: unknown) =>
  error instanceof Error &&
  /UNIQUE constraint failed/i.test(`${error.message} ${String(error.cause)}`);

decisionRoutes.get("/", async (c) => {
  const auth = c.get("auth");
  const query = parseQuery(c, decisionsQuerySchema);
  const db = getDb(c.env);
  const allowed = await auth.allowedProjectIds();
  if (query.projectId && !allowed.includes(query.projectId)) throw apiError(404, "not_found");
  const filters: SQL[] = [];
  if (query.projectId) filters.push(eq(decisions.projectId, query.projectId));
  if (query.taskId) filters.push(eq(decisions.taskId, query.taskId));
  const rows = await db
    .select()
    .from(decisions)
    .where(and(visibleTo(auth.team.id, allowed), ...filters))
    .orderBy(desc(decisions.decidedOn), desc(decisions.createdAt))
    .limit(MAX_DECISIONS_LISTED);
  const actor = await actorFor(auth);
  const canRecord = query.projectId
    ? can(actor, "record_decision", { projectId: query.projectId })
    : can(actor, "record_decision", { projectId: null }) ||
      actor.ownBranchIds.some((projectId) => can(actor, "record_decision", { projectId }));
  const body: DecisionsResponse = { decisions: await viewOf(db, auth, rows), canRecord };
  return c.json(body);
});

decisionRoutes.get("/:id", async (c) => {
  const auth = c.get("auth");
  const db = getDb(c.env);
  const body: DecisionResponse = { decision: await oneDecision(db, auth, c.req.param("id")) };
  return c.json(body);
});

decisionRoutes.post("/", async (c) => {
  const auth = c.get("auth");
  const body = await parseJson(c, recordDecisionRequestSchema);
  const db = getDb(c.env);
  const teamId = auth.team.id;
  if (body.projectId) await checkProject(db, auth, body.projectId);
  if (body.taskId) await checkTask(db, auth, body.taskId, body.projectId);
  if (body.supersedesId) {
    const older = await findDecision(db, auth, body.supersedesId);
    // A newer decision is about the same thing, so it sits where the old one does and is read by the same people.
    if (older.projectId !== body.projectId) throw apiError(400, "bad_request");
  }
  await ensure(auth, "record_decision", { projectId: body.projectId });
  await checkDecidedBy(db, teamId, body.decidedBy);

  const now = Date.now();
  const id = ulid(now);
  const fields = {
    id,
    projectId: body.projectId,
    title: body.title,
    decisionMd: body.decisionMd,
    whyMd: body.whyMd,
  };
  // The check and the insert are one statement, and a unique index backs it, so a decision is replaced at most once.
  let inserted: { id: string }[];
  try {
    inserted = await db.all<{ id: string }>(sql`
      INSERT INTO decisions (id, team_id, project_id, task_id, title, decision_md, why_md, decided_by, decided_on,
        supersedes_id, created_by, created_at)
      SELECT ${id}, ${teamId}, ${body.projectId}, ${body.taskId}, ${body.title}, ${body.decisionMd}, ${body.whyMd},
        ${body.decidedBy}, ${body.decidedOn}, ${body.supersedesId}, ${auth.member.id}, ${now}
      WHERE ${body.supersedesId === null ? sql`1` : sql`NOT EXISTS (SELECT 1 FROM decisions WHERE supersedes_id = ${body.supersedesId})`}
      RETURNING id`);
  } catch (error) {
    if (isUniqueClash(error)) throw apiError(409, "decision_superseded");
    throw error;
  }
  if (inserted.length === 0) throw apiError(409, "decision_superseded");
  await db.batch([
    searchEntry(db, teamId, fields),
    audit(db, auth, body.supersedesId ? "decision.superseded" : "decision.recorded", id, now),
  ]);
  const decision = await oneDecision(db, auth, id);
  return c.json({ decision } satisfies DecisionResponse, 201);
});

decisionRoutes.put("/:id", async (c) => {
  const auth = c.get("auth");
  const db = getDb(c.env);
  const existing = await findDecision(db, auth, c.req.param("id"));
  await ensure(auth, "record_decision", { projectId: existing.projectId });
  const body = await parseJson(c, editDecisionRequestSchema);
  await checkDecidedBy(db, auth.team.id, body.decidedBy);
  const now = Date.now();
  // The 24 hours are checked in the statement itself, against the time the server recorded it.
  const updated = await db
    .update(decisions)
    .set({
      title: body.title,
      decisionMd: body.decisionMd,
      whyMd: body.whyMd,
      decidedBy: body.decidedBy,
      decidedOn: body.decidedOn,
    })
    .where(
      and(
        eq(decisions.id, existing.id),
        eq(decisions.teamId, auth.team.id),
        sql`${decisions.createdAt} > ${now - DECISION_EDIT_WINDOW_MS}`,
      ),
    )
    .returning({ id: decisions.id });
  if (updated.length === 0) throw apiError(409, "decision_locked");
  await db.batch([
    removeFromSearch(db, existing.id),
    searchEntry(db, auth.team.id, {
      id: existing.id,
      projectId: existing.projectId,
      title: body.title,
      decisionMd: body.decisionMd,
      whyMd: body.whyMd,
    }),
    audit(db, auth, "decision.edited", existing.id, now),
  ]);
  return c.json({ decision: await oneDecision(db, auth, existing.id) } satisfies DecisionResponse);
});
