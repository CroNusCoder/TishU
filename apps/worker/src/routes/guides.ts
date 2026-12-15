import {
  createGuideRequestSchema,
  type GuideDetail,
  idSchema,
  type ListGuidesResponse,
  listGuidesQuerySchema,
  restoreGuideRequestSchema,
  updateGuideRequestSchema,
} from "@tishu/shared";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { removeFromSearch, replaceGuideInSearch } from "../search";
import { inIds } from "../auth/access";
import { allowed } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  guides as guidesTable,
  guideVersions,
  members,
  projects,
  taskGuides,
  tasks,
  teams,
} from "../db/schema";
import { canReadGuide, canWriteGuide, readableOnly } from "../lib/guides";
import { apiError, isUniqueViolation, parseJson, parseQuery } from "../lib/http";
import { auditSource, type AppEnv, type AuthContext } from "../types";

const MAX_GUIDES = 500;

const MAX_VERSIONS = 100;

type GuideAction = "guide.created" | "guide.updated" | "guide.restored" | "guide.archived";

const audit = (
  db: Db,
  auth: AuthContext,
  action: GuideAction,
  guideId: string,
  at: number,
  detail?: Record<string, unknown>,
) =>
  db.insert(auditLog).values({
    id: ulid(at),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action,
    targetKind: "guide",
    targetId: guideId,
    detail,
    at,
  });

const touchTeam = (db: Db, teamId: string, now: number) =>
  db.update(teams).set({ changedAt: now }).where(eq(teams.id, teamId));

const summaryColumns = {
  id: guidesTable.id,
  title: guidesTable.title,
  projectId: guidesTable.projectId,
  projectName: projects.name,
  version: guidesTable.version,
  updatedAt: guidesTable.updatedAt,
  updatedByName: members.name,
};

function selectSummaries(db: Db) {
  return db
    .select(summaryColumns)
    .from(guidesTable)
    .leftJoin(projects, eq(projects.id, guidesTable.projectId))
    .innerJoin(members, eq(members.id, guidesTable.updatedBy));
}

/** The guide, only if they may read it. "Doesn't exist" and "not yours" are the same 404 (fixed decision 5). */
export async function findReadableGuide(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [guide] = await db
    .select({
      id: guidesTable.id,
      title: guidesTable.title,
      projectId: guidesTable.projectId,
      version: guidesTable.version,
      bodyMd: guidesTable.bodyMd,
    })
    .from(guidesTable)
    .where(
      and(
        eq(guidesTable.id, id.data),
        eq(guidesTable.teamId, auth.team.id),
        isNull(guidesTable.archivedAt),
      ),
    );
  if (!guide || !(await canReadGuide(auth, guide))) throw apiError(404, "not_found");
  return guide;
}

/** For a change: they can read it, so they learn it exists, and get a 403 if they may not change it. */
async function findWritableGuide(db: Db, auth: AuthContext, rawId: string) {
  const guide = await findReadableGuide(db, auth, rawId);
  if (!(await canWriteGuide(auth, guide))) throw apiError(403, "forbidden");
  return guide;
}

/** A guide can go in a project they can see and write guides for, or with no project when they may write team guides. */
async function checkTarget(auth: AuthContext, projectId: string | null) {
  if (projectId !== null && !(await auth.allowedProjectIds()).includes(projectId)) {
    throw apiError(404, "not_found");
  }
  if (!(await canWriteGuide(auth, { projectId }))) throw apiError(403, "forbidden");
}

export const guides = new Hono<AppEnv>();

guides.get("/", async (c) => {
  const auth = c.var.auth;
  const query = parseQuery(c, listGuidesQuerySchema);
  const db = getDb(c.env);
  const projectIds = await auth.allowedProjectIds();
  if (query.projectId && query.projectId !== "team" && !projectIds.includes(query.projectId)) {
    throw apiError(404, "not_found");
  }
  const rows = await selectSummaries(db)
    .where(
      and(
        eq(guidesTable.teamId, auth.team.id),
        isNull(guidesTable.archivedAt),
        query.projectId === "team"
          ? isNull(guidesTable.projectId)
          : query.projectId
            ? eq(guidesTable.projectId, query.projectId)
            : undefined,
      ),
    )
    .orderBy(asc(guidesTable.title), asc(guidesTable.id))
    .limit(MAX_GUIDES);

  const writable = await Promise.all(
    projectIds.map(async (projectId) =>
      (await allowed(auth, "write_guides", { projectId })) ? projectId : null,
    ),
  );
  return c.json<ListGuidesResponse>({
    guides: await readableOnly(auth, rows),
    canCreate: {
      team: await canWriteGuide(auth, { projectId: null }),
      projectIds: writable.filter((id): id is string => id !== null),
    },
  });
});

guides.post("/", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createGuideRequestSchema);
  await checkTarget(auth, body.projectId);
  const db = getDb(c.env);
  const now = Date.now();
  const id = ulid(now);
  await db.batch([
    db.insert(guidesTable).values({
      id,
      teamId: auth.team.id,
      projectId: body.projectId,
      title: body.title,
      bodyMd: body.body,
      version: 1,
      updatedBy: auth.member.id,
      updatedAt: now,
      createdAt: now,
    }),
    db.insert(guideVersions).values({
      teamId: auth.team.id,
      guideId: id,
      version: 1,
      bodyMd: body.body,
      updatedBy: auth.member.id,
      via: auth.via,
      at: now,
    }),
    ...replaceGuideInSearch(db, {
      id,
      teamId: auth.team.id,
      projectId: body.projectId,
      title: body.title,
      body: body.body,
    }),
    audit(db, auth, "guide.created", id, now, { projectId: body.projectId }),
    touchTeam(db, auth.team.id, now),
  ]);
  return c.json({ id, version: 1 }, 201);
});

guides.get("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const guide = await findReadableGuide(db, auth, c.req.param("id"));
  const [[summary], versions, [used]] = await Promise.all([
    selectSummaries(db).where(
      and(eq(guidesTable.id, guide.id), eq(guidesTable.teamId, auth.team.id)),
    ),
    db
      .select({
        version: guideVersions.version,
        updatedByName: members.name,
        at: guideVersions.at,
        via: guideVersions.via,
      })
      .from(guideVersions)
      .innerJoin(members, eq(members.id, guideVersions.updatedBy))
      .where(and(eq(guideVersions.guideId, guide.id), eq(guideVersions.teamId, auth.team.id)))
      .orderBy(desc(guideVersions.version))
      .limit(MAX_VERSIONS),
    db
      .select({ count: sql<number>`COUNT(*)` })
      .from(taskGuides)
      .innerJoin(tasks, eq(tasks.id, taskGuides.taskId))
      .where(
        and(
          eq(taskGuides.guideId, guide.id),
          eq(taskGuides.teamId, auth.team.id),
          isNull(tasks.archivedAt),
          // Only tasks they could open, so the count can't hint at other projects.
          inIds(tasks.projectId, await auth.allowedProjectIds()),
        ),
      ),
  ]);
  if (!summary) throw apiError(404, "not_found");
  return c.json<GuideDetail>({
    ...summary,
    body: guide.bodyMd,
    versions,
    usedInTasks: used?.count ?? 0,
    can: { edit: await canWriteGuide(auth, guide) },
  });
});

guides.get("/:id/versions/:version", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const guide = await findReadableGuide(db, auth, c.req.param("id"));
  const version = Number(c.req.param("version"));
  if (!Number.isInteger(version) || version < 1) throw apiError(404, "not_found");
  const [row] = await db
    .select({ version: guideVersions.version, body: guideVersions.bodyMd })
    .from(guideVersions)
    .where(
      and(
        eq(guideVersions.guideId, guide.id),
        eq(guideVersions.version, version),
        eq(guideVersions.teamId, auth.team.id),
      ),
    );
  if (!row) throw apiError(404, "not_found");
  return c.json(row);
});

guides.patch("/:id", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, updateGuideRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const guide = await findWritableGuide(db, auth, c.req.param("id"));
  // Moving a guide needs the right to write guides where it goes, as well as where it was.
  const moving = body.projectId !== undefined && body.projectId !== guide.projectId;
  if (moving) await checkTarget(auth, body.projectId ?? null);

  // Each save of new text is a version. Saving the same text, or only a new title or project, isn't.
  const textChanged = body.body !== undefined && body.body !== guide.bodyMd;
  const version = textChanged ? guide.version + 1 : guide.version;
  const update = db
    .update(guidesTable)
    .set({
      updatedBy: auth.member.id,
      updatedAt: now,
      ...(textChanged && { version, bodyMd: body.body }),
      ...(body.title !== undefined && { title: body.title }),
      ...(moving && { projectId: body.projectId ?? null }),
    })
    .where(
      and(
        eq(guidesTable.id, guide.id),
        eq(guidesTable.teamId, auth.team.id),
        // New text only replaces the version it was written over. If someone saved first, their version took this
        // number, the insert below clashes, and the whole batch is rolled back instead of losing their words.
        textChanged ? eq(guidesTable.version, guide.version) : undefined,
      ),
    );
  const changes = {
    ...(textChanged && { body: true }),
    ...(body.title !== undefined && body.title !== guide.title && { title: true }),
    ...(moving && { from: guide.projectId, to: body.projectId ?? null }),
  };
  await db
    .batch([
      update,
      ...(textChanged
        ? [
            db.insert(guideVersions).values({
              teamId: auth.team.id,
              guideId: guide.id,
              version,
              bodyMd: body.body ?? "",
              updatedBy: auth.member.id,
              via: auth.via,
              at: now,
            }),
          ]
        : []),
      ...replaceGuideInSearch(db, {
        id: guide.id,
        teamId: auth.team.id,
        projectId: moving ? (body.projectId ?? null) : guide.projectId,
        title: body.title ?? guide.title,
        body: textChanged ? (body.body ?? "") : guide.bodyMd,
      }),
      audit(db, auth, "guide.updated", guide.id, now, changes),
      touchTeam(db, auth.team.id, now),
    ])
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) {
        throw apiError(409, "edited_elsewhere");
      }
      throw error;
    });
  return c.json({ version });
});

/** Restoring copies an old version into a new one, so history only grows. */
guides.post("/:id/restore", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, restoreGuideRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const guide = await findWritableGuide(db, auth, c.req.param("id"));
  if (body.version === guide.version) throw apiError(400, "bad_request");
  const [old] = await db
    .select({ body: guideVersions.bodyMd })
    .from(guideVersions)
    .where(
      and(
        eq(guideVersions.guideId, guide.id),
        eq(guideVersions.version, body.version),
        eq(guideVersions.teamId, auth.team.id),
      ),
    );
  if (!old) throw apiError(404, "not_found");
  const version = guide.version + 1;
  await db.batch([
    db.insert(guideVersions).values({
      teamId: auth.team.id,
      guideId: guide.id,
      version,
      bodyMd: old.body,
      updatedBy: auth.member.id,
      via: auth.via,
      at: now,
    }),
    db
      .update(guidesTable)
      .set({ version, bodyMd: old.body, updatedBy: auth.member.id, updatedAt: now })
      .where(and(eq(guidesTable.id, guide.id), eq(guidesTable.teamId, auth.team.id))),
    ...replaceGuideInSearch(db, {
      id: guide.id,
      teamId: auth.team.id,
      projectId: guide.projectId,
      title: guide.title,
      body: old.body,
    }),
    audit(db, auth, "guide.restored", guide.id, now, { from: body.version, version }),
    touchTeam(db, auth.team.id, now),
  ]);
  return c.json({ version });
});

/** Archived guides leave the library and every task's guide block. Their versions stay for the audit trail. */
guides.post("/:id/archive", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const guide = await findWritableGuide(db, auth, c.req.param("id"));
  await db.batch([
    db
      .update(guidesTable)
      .set({ archivedAt: now })
      .where(and(eq(guidesTable.id, guide.id), eq(guidesTable.teamId, auth.team.id))),
    removeFromSearch(db, guide.id),
    audit(db, auth, "guide.archived", guide.id, now),
    touchTeam(db, auth.team.id, now),
  ]);
  return c.json({ ok: true });
});
