import {
  createCommentRequestSchema,
  createTaskRequestSchema,
  idSchema,
  updateTaskRequestSchema,
} from "@tishu/shared";
import { and, eq, isNull, ne } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { loadAllowedProjectIds } from "../auth/access";
import { canAssignOthers, canChangeTaskStatus } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { comments, members, tasks as tasksTable, teams } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

/** The task, only if this member may see it. "Doesn't exist" and "not yours" are the same 404, so ids can't be probed. */
async function findVisibleTask(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [task] = await db
    .select()
    .from(tasksTable)
    .where(
      and(
        eq(tasksTable.id, id.data),
        eq(tasksTable.teamId, auth.team.id),
        isNull(tasksTable.archivedAt),
      ),
    );
  if (!task || !(await auth.allowedProjectIds()).includes(task.projectId)) {
    throw apiError(404, "not_found");
  }
  return task;
}

export const tasks = new Hono<AppEnv>();

// A thin API for now, so permissions can be enforced and tested. Step 10 adds the rest.

tasks.post("/", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createTaskRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  if (!(await auth.allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");

  // An intern's own task needs no setting, so leaving out the assignee means "me".
  const assigneeId = body.assigneeId ?? (auth.member.role === "intern" ? auth.member.id : null);
  if (assigneeId !== null && assigneeId !== auth.member.id) {
    if (!canAssignOthers(auth)) throw apiError(403, "forbidden");
    const [assignee] = await db
      .select({ id: members.id, role: members.role })
      .from(members)
      .where(
        and(
          eq(members.id, assigneeId),
          eq(members.teamId, auth.team.id),
          ne(members.status, "revoked"),
        ),
      );
    if (!assignee) throw apiError(400, "bad_request");
    // Otherwise they'd be assigned a task they can't open.
    const theirs = await loadAllowedProjectIds(db, assignee, auth.team.id);
    if (!theirs.includes(body.projectId)) throw apiError(400, "bad_request");
  }

  const id = ulid(now);
  await db.batch([
    db.insert(tasksTable).values({
      id,
      teamId: auth.team.id,
      projectId: body.projectId,
      title: body.title,
      assigneeId,
      createdBy: auth.member.id,
      createdAt: now,
      updatedAt: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, auth.team.id)),
  ]);
  return c.json({ id, assigneeId }, 201);
});

tasks.get("/:id", async (c) => {
  return c.json(await findVisibleTask(getDb(c.env), c.var.auth, c.req.param("id")));
});

tasks.patch("/:id", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, updateTaskRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  if (!canChangeTaskStatus(auth, task)) throw apiError(403, "forbidden");

  await db.batch([
    db
      .update(tasksTable)
      .set({
        status: body.status,
        doneAt: body.status === "done" ? now : null,
        updatedAt: now,
      })
      .where(and(eq(tasksTable.id, task.id), eq(tasksTable.teamId, auth.team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, auth.team.id)),
  ]);
  return c.json({ ok: true });
});

tasks.post("/:id/comments", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createCommentRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));

  const id = ulid(now);
  await db.batch([
    db.insert(comments).values({
      id,
      teamId: auth.team.id,
      taskId: task.id,
      authorId: auth.member.id,
      body: body.body,
      createdAt: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, auth.team.id)),
  ]);
  return c.json({ id }, 201);
});
