import {
  can,
  createShareLinkRequestSchema,
  type CreateShareLinkResponse,
  DEFAULT_TEAM_SETTINGS,
  idSchema,
  OPEN_TASK_STATUSES,
  SHARE_PASSCODE_HEADER,
  SHARE_PASSCODE_LOCK_MS,
  SHARE_PASSCODE_MAX_TRIES,
  SHARE_RECENT_DONE_DAYS,
  SHARE_TASK_LIMIT,
  type ShareLink,
  shareLinkQuerySchema,
  type ShareLinksResponse,
  sharePasscodeSchema,
  type SharedBranchResponse,
  type SharedProject,
  shareTokenSchema,
  type ProjectNode,
  type TaskStatus,
} from "@tishu/shared";
import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ulid } from "ulid";
import { randomToken } from "../auth/sessions";
import { actorFor, ensure } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, projects, shareLinks, teams } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { isReadOnly } from "../lib/read-only";
import { buildTree, loadTreeData } from "../lib/tree";
import { auditSource, type AppEnv, type AuthContext } from "../types";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Live links a team may have at once, so a script can't fill the table. */
export const MAX_LIVE_SHARE_LINKS = 100;

/** 16 random bytes, base64url: the salt for a passcode. */
function newSalt() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A salted SHA-256, not a slow hash: the Workers free plan gives a request 10 ms of CPU. A passcode is a second lock on
 * an address that already carries 256 random bits, and wrong tries lock the link (docs/plans/5.10.md).
 */
const hashPasscode = (salt: string, passcode: string) => sha256Hex(`${salt}:${passcode}`);

/** Compares two hex digests without stopping at the first difference. */
function sameDigest(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

type LinkRow = typeof shareLinks.$inferSelect;

async function toShareLink(
  auth: AuthContext,
  row: LinkRow & { projectName: string; createdByName: string | null },
): Promise<ShareLink> {
  const actor = await actorFor(auth);
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    label: row.label,
    createdByName: row.createdByName,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    hasPasscode: row.passcodeHash !== null,
    showNames: row.showNames,
    views: row.views,
    lastViewedAt: row.lastViewedAt,
    canRevoke: can(actor, "manage_share_links", { projectId: row.projectId }),
  };
}

function selectLinks(db: Db) {
  return db
    .select({
      id: shareLinks.id,
      teamId: shareLinks.teamId,
      projectId: shareLinks.projectId,
      tokenHash: shareLinks.tokenHash,
      label: shareLinks.label,
      createdBy: shareLinks.createdBy,
      createdAt: shareLinks.createdAt,
      expiresAt: shareLinks.expiresAt,
      passcodeSalt: shareLinks.passcodeSalt,
      passcodeHash: shareLinks.passcodeHash,
      showNames: shareLinks.showNames,
      revokedAt: shareLinks.revokedAt,
      views: shareLinks.views,
      lastViewedAt: shareLinks.lastViewedAt,
      failedTries: shareLinks.failedTries,
      lockedUntil: shareLinks.lockedUntil,
      projectName: projects.name,
      createdByName: members.name,
    })
    .from(shareLinks)
    .innerJoin(projects, eq(projects.id, shareLinks.projectId))
    .leftJoin(members, eq(members.id, shareLinks.createdBy));
}

/** Links that still work: not revoked, not expired, on a project that isn't archived. */
const live = (teamId: string, now: number) =>
  and(
    eq(shareLinks.teamId, teamId),
    isNull(shareLinks.revokedAt),
    gt(shareLinks.expiresAt, now),
    isNull(projects.archivedAt),
  );

/**
 * `/api/share-links` (step 5.10), signed in. Owners and admins see and revoke every live link (the team settings page);
 * a lead those for their own branches. Everyone else gets an empty list.
 */
export const shareLinkRoutes = new Hono<AppEnv>();

shareLinkRoutes.get("/", async (c) => {
  const auth = c.var.auth;
  const { projectId } = parseQuery(c, shareLinkQuerySchema);
  const actor = await actorFor(auth);
  const now = Date.now();
  const rows = await selectLinks(getDb(c.env))
    .where(
      projectId === undefined
        ? live(auth.team.id, now)
        : and(live(auth.team.id, now), eq(shareLinks.projectId, projectId)),
    )
    .orderBy(desc(shareLinks.createdAt), desc(shareLinks.id));
  const mine = rows.filter((row) => can(actor, "manage_share_links", { projectId: row.projectId }));
  const links = await Promise.all(mine.map((row) => toShareLink(auth, row)));
  return c.json<ShareLinksResponse>({ links });
});

shareLinkRoutes.post("/", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createShareLinkRequestSchema);
  const db = getDb(c.env);
  const [project] = await db
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.teamId, auth.team.id),
        eq(projects.id, body.projectId),
        isNull(projects.archivedAt),
      ),
    );
  if (!project) throw apiError(404, "not_found");
  await ensure(auth, "manage_share_links", { projectId: project.id }, 404);

  const now = Date.now();
  const [counted] = await db
    .select({ n: sql<number>`COUNT(*)` })
    .from(shareLinks)
    .where(
      and(
        eq(shareLinks.teamId, auth.team.id),
        isNull(shareLinks.revokedAt),
        gt(shareLinks.expiresAt, now),
      ),
    );
  if ((counted?.n ?? 0) >= MAX_LIVE_SHARE_LINKS) throw apiError(409, "too_many_share_links");

  const token = randomToken();
  const salt = body.passcode === null ? null : newSalt();
  const row: typeof shareLinks.$inferInsert = {
    id: ulid(now),
    teamId: auth.team.id,
    projectId: project.id,
    tokenHash: await sha256Hex(token),
    label: body.label,
    createdBy: auth.member.id,
    createdAt: now,
    expiresAt: now + body.expiresInDays * DAY_MS,
    passcodeSalt: salt,
    passcodeHash:
      salt === null || body.passcode === null ? null : await hashPasscode(salt, body.passcode),
    showNames: body.showNames,
  };
  await db.batch([
    db.insert(shareLinks).values(row),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: auth.team.id,
      actorId: auth.member.id,
      source: auditSource(auth),
      action: "share_link.created",
      targetKind: "share_link",
      targetId: row.id,
      detail: {
        projectId: project.id,
        expiresAt: row.expiresAt,
        passcode: salt !== null,
        showNames: body.showNames,
      },
      at: now,
    }),
  ]);
  const [created] = await selectLinks(db).where(eq(shareLinks.id, row.id));
  if (!created) throw new Error("share link not found after insert");
  return c.json<CreateShareLinkResponse>({ link: await toShareLink(auth, created), token }, 201);
});

/** Revoking takes effect at once: every view looks the link up again. Revoking twice is fine. */
shareLinkRoutes.post("/:id/revoke", async (c) => {
  const auth = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) throw apiError(404, "not_found");
  const db = getDb(c.env);
  const [found] = await db
    .select({ id: shareLinks.id, projectId: shareLinks.projectId, revokedAt: shareLinks.revokedAt })
    .from(shareLinks)
    .where(and(eq(shareLinks.teamId, auth.team.id), eq(shareLinks.id, id.data)));
  if (!found) throw apiError(404, "not_found");
  await ensure(auth, "manage_share_links", { projectId: found.projectId }, 404);
  if (found.revokedAt === null) {
    const now = Date.now();
    await db.batch([
      db
        .update(shareLinks)
        .set({ revokedAt: now })
        .where(and(eq(shareLinks.teamId, auth.team.id), eq(shareLinks.id, found.id))),
      db.insert(auditLog).values({
        id: ulid(now),
        teamId: auth.team.id,
        actorId: auth.member.id,
        source: auditSource(auth),
        action: "share_link.revoked",
        targetKind: "share_link",
        targetId: found.id,
        detail: { projectId: found.projectId },
        at: now,
      }),
    ]);
  }
  return c.json({ ok: true });
});

/** The branch and everything under it, in map order, numbered for the page. */
function flatten(root: ProjectNode, showNames: boolean) {
  const out: { node: ProjectNode; project: SharedProject }[] = [];
  const walk = (node: ProjectNode, parentKey: number | null) => {
    const key = out.length;
    out.push({
      node,
      project: {
        key,
        parentKey,
        name: node.name,
        status: node.status,
        health: node.health.level,
        open: node.open,
        done: node.done,
        leadName: showNames ? node.ownerName : null,
      },
    });
    for (const child of node.children) walk(child, key);
  };
  walk(root, null);
  return out;
}

function findNode(nodes: ProjectNode[], id: string): ProjectNode | null {
  for (const node of nodes) {
    if (node.id === id) return node;
    const below = findNode(node.children, id);
    if (below) return below;
  }
  return null;
}

/** Nothing about a link may be told apart from a wrong address: revoked, expired, archived or a closed team. */
const notFound = () => apiError(404, "not_found");

/**
 * `GET /api/public/share/:token` (step 5.10): the shared page's data. Rate limited by IP like every public route
 * (index.ts), sets no cookies, `noindex`. The passcode comes in a header so it never sits in an address or a log.
 * Each field is picked by hand below, and test/share-links.test.ts checks the answer field by field.
 */
export async function sharedBranch(c: Context<AppEnv>) {
  c.header("cache-control", "no-store");
  c.header("x-robots-tag", "noindex, nofollow");
  c.header("referrer-policy", "no-referrer");
  const token = shareTokenSchema.safeParse(c.req.param("token"));
  if (!token.success) throw notFound();
  const db = getDb(c.env);
  const now = Date.now();
  const [link] = await db
    .select({
      id: shareLinks.id,
      teamId: shareLinks.teamId,
      projectId: shareLinks.projectId,
      expiresAt: shareLinks.expiresAt,
      revokedAt: shareLinks.revokedAt,
      passcodeSalt: shareLinks.passcodeSalt,
      passcodeHash: shareLinks.passcodeHash,
      showNames: shareLinks.showNames,
      failedTries: shareLinks.failedTries,
      lockedUntil: shareLinks.lockedUntil,
      team: teams.name,
      timezone: teams.timezone,
      suspendedAt: teams.suspendedAt,
      deletionDueAt: teams.deletionDueAt,
    })
    .from(shareLinks)
    .innerJoin(teams, eq(teams.id, shareLinks.teamId))
    .where(eq(shareLinks.tokenHash, await sha256Hex(token.data)));
  if (
    !link ||
    link.revokedAt !== null ||
    link.expiresAt <= now ||
    link.suspendedAt !== null ||
    link.deletionDueAt !== null
  ) {
    throw notFound();
  }

  if (link.passcodeHash !== null && link.passcodeSalt !== null) {
    const lockedFor = (until: number) =>
      new HTTPException(429, {
        res: new Response(JSON.stringify({ error: "too_many_tries" }), {
          status: 429,
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
            "retry-after": String(Math.max(1, Math.ceil((until - now) / 1000))),
          },
        }),
      });
    if (link.lockedUntil !== null && link.lockedUntil > now) throw lockedFor(link.lockedUntil);
    const given = c.req.header(SHARE_PASSCODE_HEADER);
    if (given === undefined || given === "") throw apiError(401, "passcode_required");
    // Gate E: a try can't be counted while the app is read-only, so no passcode is checked then either; otherwise
    // guessing would be unlimited for as long as the switch is on.
    if (isReadOnly(c.env)) throw apiError(503, "read_only");
    // Gate E: the try is counted before the passcode is checked, in one statement, so tries sent at the same moment
    // can't each read the same count. A lock that has run out starts the count again.
    const [counted] = await db
      .update(shareLinks)
      .set({
        failedTries: sql`CASE WHEN ${shareLinks.lockedUntil} IS NOT NULL AND ${shareLinks.lockedUntil} <= ${now} THEN 1 ELSE ${shareLinks.failedTries} + 1 END`,
        lockedUntil: sql`CASE WHEN ${shareLinks.lockedUntil} IS NOT NULL AND ${shareLinks.lockedUntil} <= ${now} THEN NULL ELSE ${shareLinks.lockedUntil} END`,
      })
      .where(eq(shareLinks.id, link.id))
      .returning({ tries: shareLinks.failedTries, lockedUntil: shareLinks.lockedUntil });
    const tries = counted?.tries ?? SHARE_PASSCODE_MAX_TRIES + 1;
    const stillLocked = counted?.lockedUntil ?? null;
    if (stillLocked !== null && stillLocked > now) throw lockedFor(stillLocked);
    if (tries > SHARE_PASSCODE_MAX_TRIES) {
      const until = now + SHARE_PASSCODE_LOCK_MS;
      await db
        .update(shareLinks)
        .set({ lockedUntil: until })
        .where(and(eq(shareLinks.id, link.id), isNull(shareLinks.lockedUntil)));
      throw lockedFor(until);
    }
    const parsed = sharePasscodeSchema.safeParse(given);
    const right =
      parsed.success &&
      sameDigest(await hashPasscode(link.passcodeSalt, parsed.data), link.passcodeHash);
    if (right) {
      // The right passcode gives back only the try it took, so a viewer can't wipe out someone else's wrong guesses.
      await db
        .update(shareLinks)
        .set({ failedTries: sql`MAX(${shareLinks.failedTries} - 1, 0)` })
        .where(eq(shareLinks.id, link.id));
    } else {
      if (tries >= SHARE_PASSCODE_MAX_TRIES) {
        await db
          .update(shareLinks)
          .set({ lockedUntil: now + SHARE_PASSCODE_LOCK_MS })
          .where(and(eq(shareLinks.id, link.id), isNull(shareLinks.lockedUntil)));
      }
      throw notFound();
    }
  }

  const data = await loadTreeData(db, link.teamId, link.timezone, now);
  const owner = {
    id: "share-link",
    role: "owner" as const,
    settings: DEFAULT_TEAM_SETTINGS,
    ownBranchIds: [],
  };
  const root = findNode(
    buildTree(data, new Set(data.projects.map((p) => p.id)), owner),
    link.projectId,
  );
  if (!root) throw notFound();
  const flat = flatten(root, link.showNames);
  const keyOf = new Map(flat.map(({ node, project }) => [node.id, project.key]));
  const ids = JSON.stringify(flat.map(({ node }) => node.id));
  const doneSince = now - SHARE_RECENT_DONE_DAYS * DAY_MS;
  const open = sql.raw(`(${OPEN_TASK_STATUSES.map((s) => `'${s}'`).join(", ")})`);
  // Walk the branch's projects and look up each one's tasks by project, so a big team's other tasks aren't read.
  const listed = () => sql`
    FROM json_each(${ids}) j CROSS JOIN tasks t ON t.project_id = j.value
    WHERE +t.team_id = ${link.teamId} AND t.archived_at IS NULL
      AND (t.status IN ${open} OR (t.status = 'done' AND t.done_at >= ${doneSince}))`;
  const [rows, total] = await Promise.all([
    db.all<{ title: string; status: TaskStatus; project_id: string; assignee: string | null }>(sql`
      SELECT t.title, t.status, t.project_id,
        ${link.showNames ? sql`(SELECT m.name FROM members m WHERE m.id = t.assignee_id)` : sql`NULL`} AS assignee
      ${listed()}
      ORDER BY t.status = 'done', t.due_at IS NULL, t.due_at, t.id
      LIMIT ${SHARE_TASK_LIMIT}`),
    db.all<{ n: number }>(sql`SELECT COUNT(*) AS n ${listed()}`),
  ]);
  const tasks = rows.flatMap((row) => {
    const projectKey = keyOf.get(row.project_id);
    return projectKey === undefined
      ? []
      : [{ title: row.title, status: row.status, projectKey, assigneeName: row.assignee }];
  });

  // Count the view, and clear any wrong tries now that the passcode was right. Not while the app is read-only.
  if (!isReadOnly(c.env)) {
    await db
      .update(shareLinks)
      .set({ views: sql`${shareLinks.views} + 1`, lastViewedAt: now, failedTries: 0 })
      .where(eq(shareLinks.id, link.id));
  }

  return c.json<SharedBranchResponse>({
    team: link.team,
    expiresAt: link.expiresAt,
    showNames: link.showNames,
    projects: flat.map(({ project }) => project),
    tasks,
    moreTasks: Math.max(0, (total[0]?.n ?? 0) - tasks.length),
  });
}
