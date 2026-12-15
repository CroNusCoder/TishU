import {
  createViewRequestSchema,
  idSchema,
  MAX_VIEWS,
  readViewFilters,
  type SavedView,
  updateViewRequestSchema,
  VIEW_NOBODY,
  type ViewFilters,
  type ViewsResponse,
} from "@tishu/shared";
import { and, asc, count, desc, eq, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { allowed, ensure } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { members, savedViews, skills } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv, AuthContext } from "../types";

/**
 * Step 3.10: saved views on Tasks. A member sees their own views and those shared with the team; anyone else's
 * personal view is a 404 like one that doesn't exist. Sharing goes through `can("share_view")`, changing and deleting
 * through `can("edit_view")`. A view only names filters: the task list still shows each person what they may see.
 */
export const viewRoutes = new Hono<AppEnv>();

const visible = (auth: AuthContext) =>
  and(
    eq(savedViews.teamId, auth.team.id),
    or(eq(savedViews.memberId, auth.member.id), eq(savedViews.shared, true)),
  );

type Row = typeof savedViews.$inferSelect & { ownerName: string };

async function toView(auth: AuthContext, row: Row): Promise<SavedView> {
  return {
    id: row.id,
    name: row.name,
    filters: readViewFilters(row.filters),
    layout: row.layout,
    shared: row.shared,
    mine: row.memberId === auth.member.id,
    canEdit: await allowed(auth, "edit_view", { memberId: row.memberId }),
    ownerName: row.ownerName,
    updatedAt: row.updatedAt,
  };
}

function selectViews(db: Db) {
  return db
    .select({
      id: savedViews.id,
      teamId: savedViews.teamId,
      memberId: savedViews.memberId,
      name: savedViews.name,
      filters: savedViews.filters,
      layout: savedViews.layout,
      shared: savedViews.shared,
      createdAt: savedViews.createdAt,
      updatedAt: savedViews.updatedAt,
      ownerName: members.name,
    })
    .from(savedViews)
    .innerJoin(members, eq(members.id, savedViews.memberId));
}

/** A view this member may see, or 404. */
async function findVisible(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await selectViews(db).where(and(eq(savedViews.id, id.data), visible(auth)));
  if (!row) throw apiError(404, "not_found");
  return row;
}

/**
 * The saver must be able to see what a filter names: a project they can open, someone on the team, a skill on the
 * team. Anything else is a 404, so a view can't be used to learn that an id exists.
 */
async function checkFilters(db: Db, auth: AuthContext, filters: ViewFilters) {
  if (filters.projectId && !(await auth.allowedProjectIds()).includes(filters.projectId)) {
    throw apiError(404, "not_found");
  }
  if (filters.personId && filters.personId !== VIEW_NOBODY) {
    const [person] = await db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.id, filters.personId),
          eq(members.teamId, auth.team.id),
          inArray(members.status, ["invited", "active"]),
        ),
      );
    if (!person) throw apiError(404, "not_found");
  }
  if (filters.skillId) {
    const [skill] = await db
      .select({ id: skills.id })
      .from(skills)
      .where(and(eq(skills.id, filters.skillId), eq(skills.teamId, auth.team.id)));
    if (!skill) throw apiError(404, "not_found");
  }
}

viewRoutes.get("/", async (c) => {
  const auth = c.var.auth;
  const rows = await selectViews(getDb(c.env))
    .where(visible(auth))
    .orderBy(desc(savedViews.shared), asc(savedViews.name), asc(savedViews.id));
  const views = await Promise.all(rows.map((row) => toView(auth, row)));
  return c.json<ViewsResponse>({ views });
});

viewRoutes.post("/", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createViewRequestSchema);
  const db = getDb(c.env);
  if (body.shared) await ensure(auth, "share_view");
  await checkFilters(db, auth, body.filters);
  const [held] = await db
    .select({ n: count() })
    .from(savedViews)
    .where(and(eq(savedViews.teamId, auth.team.id), eq(savedViews.memberId, auth.member.id)));
  if ((held?.n ?? 0) >= MAX_VIEWS) throw apiError(409, "too_many_views");

  const now = Date.now();
  const id = ulid(now);
  await db.insert(savedViews).values({
    id,
    teamId: auth.team.id,
    memberId: auth.member.id,
    name: body.name,
    filters: body.filters,
    layout: body.layout,
    shared: body.shared,
    createdAt: now,
    updatedAt: now,
  });
  return c.json<SavedView>(await toView(auth, await findVisible(db, auth, id)), 201);
});

viewRoutes.patch("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const row = await findVisible(db, auth, c.req.param("id"));
  const body = await parseJson(c, updateViewRequestSchema);
  await ensure(auth, "edit_view", { memberId: row.memberId });
  // Sharing needs the right to share; taking a view back to its maker doesn't.
  if (body.shared === true && !row.shared) await ensure(auth, "share_view");
  if (body.filters) await checkFilters(db, auth, body.filters);

  const changes = {
    ...(body.name !== undefined && { name: body.name }),
    ...(body.filters !== undefined && { filters: body.filters }),
    ...(body.layout !== undefined && { layout: body.layout }),
    ...(body.shared !== undefined && { shared: body.shared }),
    updatedAt: Date.now(),
  };
  await db
    .update(savedViews)
    .set(changes)
    .where(and(eq(savedViews.id, row.id), eq(savedViews.teamId, auth.team.id)));
  // An owner who takes a lead's view back to its maker can no longer list it, so this answers from the row as changed.
  return c.json<SavedView>(await toView(auth, { ...row, ...changes }));
});

viewRoutes.delete("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const row = await findVisible(db, auth, c.req.param("id"));
  await ensure(auth, "edit_view", { memberId: row.memberId });
  await db
    .delete(savedViews)
    .where(and(eq(savedViews.id, row.id), eq(savedViews.teamId, auth.team.id)));
  return c.json({ ok: true });
});
