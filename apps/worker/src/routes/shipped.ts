import {
  MAX_SHIPPED_LISTED,
  shippedNoteLine,
  type ShippedReactionResponse,
  type ShippedResponse,
  taskKey,
  thisWeekIn,
  zonedDay,
} from "@tishu/shared";
import { and, desc, eq, gte, isNull, lte, type SQL, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { inIds } from "../auth/access";
import { requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { members, projects, reviews, shippedReactions, submissions, tasks } from "../db/schema";
import { apiError } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

// Step 3.05: the shipped wall. Work approved this team week, by project access, newest first, with one "Nice work"
// per person on each. Guests are outside the team and get a 404 for all of it.

export const shippedRoutes = new Hono<AppEnv>();
shippedRoutes.use("*", requireCan("see_shipped"));

/** Approvals this member may see: the team's own, on tasks that aren't archived, in projects they can open. */
async function selectShipped(db: Db, auth: AuthContext, where: SQL | undefined, limit: number) {
  const me = auth.member.id;
  return db
    .select({
      id: reviews.id,
      approvedAt: reviews.createdAt,
      noteMd: submissions.noteMd,
      personId: submissions.memberId,
      personName: members.name,
      taskId: tasks.id,
      taskNumber: tasks.number,
      taskTitle: tasks.title,
      projectId: projects.id,
      projectName: projects.name,
      reactions: sql<number>`(SELECT count(*) FROM ${shippedReactions} sr WHERE sr.review_id = ${reviews.id})`,
      reacted: sql<number>`EXISTS (SELECT 1 FROM ${shippedReactions} sr WHERE sr.review_id = ${reviews.id} AND sr.member_id = ${me})`,
    })
    .from(reviews)
    .innerJoin(submissions, eq(submissions.id, reviews.submissionId))
    .innerJoin(tasks, eq(tasks.id, submissions.taskId))
    .innerJoin(projects, eq(projects.id, tasks.projectId))
    .innerJoin(members, eq(members.id, submissions.memberId))
    .where(
      and(
        eq(reviews.teamId, auth.team.id),
        eq(reviews.decision, "approved"),
        eq(tasks.teamId, auth.team.id),
        isNull(tasks.archivedAt),
        inIds(tasks.projectId, await auth.allowedProjectIds()),
        where,
      ),
    )
    .orderBy(desc(reviews.createdAt), desc(reviews.id))
    .limit(limit);
}

shippedRoutes.get("/", async (c) => {
  const auth = c.var.auth;
  const week = thisWeekIn(auth.team.timezone, Date.now());
  const rows = await selectShipped(
    getDb(c.env),
    auth,
    and(gte(reviews.createdAt, week.start), lte(reviews.createdAt, week.end)),
    MAX_SHIPPED_LISTED,
  );
  return c.json<ShippedResponse>({
    weekStart: zonedDay(week.start, auth.team.timezone),
    weekEnd: zonedDay(week.end, auth.team.timezone),
    items: rows.map((row) => ({
      id: row.id,
      task: {
        id: row.taskId,
        key: taskKey(auth.team.taskPrefix, row.taskNumber ?? 0),
        title: row.taskTitle,
      },
      person: { id: row.personId, name: row.personName },
      project: { id: row.projectId, name: row.projectName },
      note: shippedNoteLine(row.noteMd),
      approvedAt: row.approvedAt,
      reactions: Number(row.reactions),
      reacted: Boolean(row.reacted),
    })),
  });
});

/** The approval, if this member may see it, or a 404. */
async function findShipped(db: Db, auth: AuthContext, id: string) {
  const [row] = await selectShipped(db, auth, eq(reviews.id, id), 1);
  if (!row) throw apiError(404, "not_found");
  return row;
}

async function reactionState(
  db: Db,
  auth: AuthContext,
  id: string,
): Promise<ShippedReactionResponse> {
  const row = await findShipped(db, auth, id);
  return { reactions: Number(row.reactions), reacted: Boolean(row.reacted) };
}

// One reaction per person: adding it twice changes nothing (the unique index sees to a double tap).
shippedRoutes.put("/:id/reaction", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const id = c.req.param("id");
  await findShipped(db, auth, id);
  const now = Date.now();
  await db
    .insert(shippedReactions)
    .values({
      id: ulid(now),
      teamId: auth.team.id,
      reviewId: id,
      memberId: auth.member.id,
      createdAt: now,
    })
    .onConflictDoNothing();
  return c.json(await reactionState(db, auth, id));
});

shippedRoutes.delete("/:id/reaction", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const id = c.req.param("id");
  await findShipped(db, auth, id);
  await db
    .delete(shippedReactions)
    .where(
      and(
        eq(shippedReactions.teamId, auth.team.id),
        eq(shippedReactions.reviewId, id),
        eq(shippedReactions.memberId, auth.member.id),
      ),
    );
  return c.json(await reactionState(db, auth, id));
});
