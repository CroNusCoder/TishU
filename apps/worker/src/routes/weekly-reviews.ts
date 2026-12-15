import {
  addDays,
  approvalFirstTimeRate,
  type Actor,
  can,
  idSchema,
  saveReviewNotesRequestSchema,
  taskKey,
  type WeeklyReviewDetail,
  weeklyReviewFactsSchema,
  type WeeklyReviewsResponse,
} from "@tishu/shared";
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { actorFor, requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, projects, teams, weeklyReviews } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import { emailReview } from "../email/review";
import { mailerFor } from "../email/send";
import { auditSource, type AppEnv, type AuthContext } from "../types";

// Step 3.02: the weekly review. Published ones for the team, drafts for owners and admins; every fact limited to the
// projects the reader may see.

export const weeklyReviewRoutes = new Hono<AppEnv>();
weeklyReviewRoutes.use("*", requireCan("see_weekly_review"));

const HOUR_MS = 60 * 60 * 1000;

type Row = typeof weeklyReviews.$inferSelect;

/** The review, or 404: another team's, a draft for someone who can't manage it, or no such id. */
export async function findReview(db: Db, auth: AuthContext, actor: Actor, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await db
    .select()
    .from(weeklyReviews)
    .where(and(eq(weeklyReviews.id, id.data), eq(weeklyReviews.teamId, auth.team.id)));
  if (!row) throw apiError(404, "not_found");
  if (row.publishedAt === null && !can(actor, "manage_weekly_review")) {
    throw apiError(404, "not_found");
  }
  return row;
}

const summaryOf = (row: Row) => ({
  id: row.id,
  weekStart: row.weekStart,
  weekEnd: addDays(row.weekStart, 6),
  publishedAt: row.publishedAt,
});

async function namesOf(db: Db, teamId: string, table: "projects" | "members", ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map<string, string>();
  const rows =
    table === "projects"
      ? await db
          .select({ id: projects.id, name: projects.name })
          .from(projects)
          .where(and(eq(projects.teamId, teamId), inArray(projects.id, unique)))
      : await db
          .select({ id: members.id, name: members.name })
          .from(members)
          .where(and(eq(members.teamId, teamId), inArray(members.id, unique)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

/** One review as this reader may see it. */
export async function detailFor(
  db: Db,
  auth: AuthContext,
  actor: Actor,
  row: Row,
): Promise<WeeklyReviewDetail> {
  const facts = weeklyReviewFactsSchema.parse(row.facts);
  const visible = new Set(await auth.allowedProjectIds());
  const manages = can(actor, "manage_weekly_review");
  const sees = (projectId: string) => visible.has(projectId);

  const approved = facts.approved.filter((fact) => sees(fact.projectId));
  const slipped = facts.slipped.filter((fact) => sees(fact.projectId));
  const red = facts.red.filter((fact) => sees(fact.projectId));
  const mayResolveSomewhere = manages || actor.ownBranchIds.length > 0;
  const blocked = mayResolveSomewhere
    ? facts.blocked.filter(
        (fact) =>
          sees(fact.projectId) && can(actor, "resolve_blocked", { projectId: fact.projectId }),
      )
    : null;
  const noCheckins = manages ? facts.noCheckins : null;

  const [projectNames, people, team] = await Promise.all([
    namesOf(db, auth.team.id, "projects", [
      ...approved.map((fact) => fact.projectId),
      ...slipped.map((fact) => fact.projectId),
      ...red.map((fact) => fact.projectId),
      ...(blocked ?? []).map((fact) => fact.projectId),
    ]),
    namesOf(db, auth.team.id, "members", [
      ...approved.map((fact) => fact.memberId),
      ...slipped.flatMap((fact) => (fact.assigneeId ? [fact.assigneeId] : [])),
      ...(blocked ?? []).map((fact) => fact.memberId),
      ...(noCheckins ?? []),
      ...(row.publishedBy ? [row.publishedBy] : []),
    ]),
    db.select({ prefix: teams.taskPrefix }).from(teams).where(eq(teams.id, auth.team.id)),
  ]);
  const project = (id: string) => ({ id, name: projectNames.get(id) ?? "A removed project" });
  const person = (id: string) => ({ id, name: people.get(id) ?? "Someone who has left" });
  const prefix = team[0]?.prefix ?? null;

  return {
    ...summaryOf(row),
    compiledAt: row.compiledAt,
    publishedBy: row.publishedBy ? person(row.publishedBy).name : null,
    notesMd: row.notesMd,
    canManage: manages,
    approved: approved.map((fact) => ({
      project: project(fact.projectId),
      person: person(fact.memberId),
      count: fact.count,
      firstTime: fact.firstTime,
    })),
    approvedTotal: approved.reduce((sum, fact) => sum + fact.count, 0),
    firstTimeRate: approvalFirstTimeRate(approved),
    slipped: slipped.map((fact) => ({
      id: fact.taskId,
      key: fact.number === null ? "" : taskKey(prefix, fact.number),
      title: fact.title,
      project: project(fact.projectId),
      assignee: fact.assigneeId ? person(fact.assigneeId) : null,
      dueAt: fact.dueAt,
    })),
    slippedCut: facts.slippedCut && slipped.length === facts.slipped.length,
    red: red.map((fact) => ({
      project: project(fact.projectId),
      longOverdue: fact.longOverdue,
      blocked: fact.blocked,
    })),
    blocked:
      blocked?.map((fact) => ({
        person: person(fact.memberId),
        project: project(fact.projectId),
        fromDay: fact.fromDay,
        hours: Math.max(0, Math.round(((fact.until ?? row.compiledAt) - fact.from) / HOUR_MS)),
        stillBlocked: fact.until === null,
      })) ?? null,
    noCheckins: noCheckins?.map(person) ?? null,
    goals: facts.goals.map((fact) => ({
      id: fact.goalId,
      title: fact.title,
      status: fact.status,
      percent: fact.percent,
      change: fact.percent === null || fact.previous === null ? null : fact.percent - fact.previous,
    })),
  };
}

/** Past weeks, newest first: published ones, and drafts for owners and admins. */
weeklyReviewRoutes.get("/", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const actor = await actorFor(auth);
  const manages = can(actor, "manage_weekly_review");
  const rows = await db
    .select()
    .from(weeklyReviews)
    .where(
      and(
        eq(weeklyReviews.teamId, auth.team.id),
        manages ? undefined : isNotNull(weeklyReviews.publishedAt),
      ),
    )
    .orderBy(desc(weeklyReviews.weekStart))
    .limit(104);
  return c.json<WeeklyReviewsResponse>({ reviews: rows.map(summaryOf), canManage: manages });
});

weeklyReviewRoutes.get("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const actor = await actorFor(auth);
  const row = await findReview(db, auth, actor, c.req.param("id"));
  return c.json<WeeklyReviewDetail>(await detailFor(db, auth, actor, row));
});

/** Notes, until it's published. Then the review stays as it was, as a record. */
weeklyReviewRoutes.put("/:id/notes", requireCan("manage_weekly_review"), async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const actor = await actorFor(auth);
  const row = await findReview(db, auth, actor, c.req.param("id"));
  const { notesMd } = await parseJson(c, saveReviewNotesRequestSchema);
  if (row.publishedAt !== null) throw apiError(409, "review_published");
  const now = Date.now();
  // Published meanwhile: the record wins.
  const changed = await db
    .update(weeklyReviews)
    .set({ notesMd })
    .where(
      and(
        eq(weeklyReviews.id, row.id),
        eq(weeklyReviews.teamId, auth.team.id),
        isNull(weeklyReviews.publishedAt),
      ),
    )
    .returning({ id: weeklyReviews.id });
  if (changed.length === 0) throw apiError(409, "review_published");
  await db.insert(auditLog).values({
    id: ulid(now),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action: "weekly_review.notes_saved",
    targetKind: "weekly_review",
    targetId: row.id,
    at: now,
  });
  return c.json<WeeklyReviewDetail>(await detailFor(db, auth, actor, { ...row, notesMd }));
});

weeklyReviewRoutes.post("/:id/publish", requireCan("manage_weekly_review"), async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const actor = await actorFor(auth);
  const row = await findReview(db, auth, actor, c.req.param("id"));
  if (row.publishedAt !== null) throw apiError(409, "review_published");
  const now = Date.now();
  const [saved] = await db
    .update(weeklyReviews)
    .set({ publishedAt: now, publishedBy: auth.member.id })
    .where(
      and(
        eq(weeklyReviews.id, row.id),
        eq(weeklyReviews.teamId, auth.team.id),
        isNull(weeklyReviews.publishedAt),
      ),
    )
    .returning();
  if (!saved) throw apiError(409, "review_published");
  await db.insert(auditLog).values({
    id: ulid(now),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action: "weekly_review.published",
    targetKind: "weekly_review",
    targetId: row.id,
    at: now,
  });
  // Step 5.02: the rest of the team hears it's out, if they asked for review emails.
  const mailer = mailerFor(c.env);
  if (mailer) await emailReview(db, mailer, auth.team, row.id, "published", now);
  return c.json<WeeklyReviewDetail>(await detailFor(db, auth, actor, saved));
});
