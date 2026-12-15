import {
  confirmationMatches,
  type DataExportKind,
  type DataExportList,
  dataExportKindSchema,
  deleteTeamRequestSchema,
  eraseMemberRequestSchema,
  type ExportLinkResponse,
  idSchema,
  startExportRequestSchema,
  type TeamDeletionResponse,
} from "@tishu/shared";
import { and, count, desc, eq, gt } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { z } from "zod";
import { ensure, requireCan } from "../auth/permissions";
import { getDb } from "../db/client";
import { auditLog, dataExports, members, teams } from "../db/schema";
import { billingRunning, deletionDue } from "../data/deletion";
import { eraseMember } from "../data/erase";
import { createExport, exportView, runExportPiece } from "../data/export";
import { signFileLink } from "../files-link";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { auditSource, type AppEnv, type AuthContext } from "../types";

/**
 * Step 5.06: exports, deleting the team, and removing a former member's details. A team export and everything that
 * deletes is the owner's alone (`can()`); anyone may export their own data.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** Exports one person may start in a day, of each kind: each one reads the whole team. */
const EXPORTS_PER_DAY = 3;
/** How much of the export a request from the open page builds. */
const PAGE_PIECE_BYTES = 3 * 1024 * 1024;

const actionFor = (kind: DataExportKind) => (kind === "team" ? "export_team" : "export_own_data");

/** An export this person may see: a team export by an owner, a personal one only by whoever asked for it. */
async function findExport(auth: AuthContext, env: AppEnv["Bindings"], rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await getDb(env)
    .select()
    .from(dataExports)
    .where(and(eq(dataExports.id, id.data), eq(dataExports.teamId, auth.team.id)));
  if (!row) throw apiError(404, "not_found");
  if (row.kind === "personal" && row.memberId !== auth.member.id) throw apiError(404, "not_found");
  await ensure(auth, actionFor(row.kind), {}, 404);
  return row;
}

export const exportRoutes = new Hono<AppEnv>();

exportRoutes.get("/", async (c) => {
  const { kind } = parseQuery(c, z.object({ kind: dataExportKindSchema }));
  const auth = c.var.auth;
  await ensure(auth, actionFor(kind), {}, 404);
  const rows = await getDb(c.env)
    .select()
    .from(dataExports)
    .where(
      and(
        eq(dataExports.teamId, auth.team.id),
        eq(dataExports.kind, kind),
        kind === "personal" ? eq(dataExports.memberId, auth.member.id) : undefined,
      ),
    )
    .orderBy(desc(dataExports.createdAt))
    .limit(10);
  return c.json<DataExportList>({ exports: rows.map(exportView) });
});

exportRoutes.post("/", async (c) => {
  const { kind } = await parseJson(c, startExportRequestSchema);
  const auth = c.var.auth;
  await ensure(auth, actionFor(kind), {}, 404);
  const db = getDb(c.env);
  const now = Date.now();
  const mine = and(
    eq(dataExports.teamId, auth.team.id),
    eq(dataExports.kind, kind),
    eq(dataExports.memberId, auth.member.id),
  );
  const [building] = await db
    .select({ id: dataExports.id })
    .from(dataExports)
    .where(and(mine, eq(dataExports.status, "building")));
  if (building) throw apiError(409, "export_in_progress");
  const [recent] = await db
    .select({ n: count() })
    .from(dataExports)
    .where(and(mine, gt(dataExports.createdAt, now - DAY_MS)));
  if ((recent?.n ?? 0) >= EXPORTS_PER_DAY) throw apiError(429, "export_limit");

  const row = await createExport(c.env, auth.team.id, auth.member.id, kind, now);
  await db.insert(auditLog).values({
    id: ulid(now),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action: kind === "team" ? "team.exported" : "member.exported",
    target: row.id,
    at: now,
  });
  return c.json(exportView(row), 201);
});

/** Builds one more piece. The page calls this while it is open; the cron does the same, more slowly, when it isn't. */
exportRoutes.post("/:id/continue", async (c) => {
  const row = await findExport(c.var.auth, c.env, c.req.param("id"));
  if (row.status === "building") await runExportPiece(c.env, row.id, Date.now(), PAGE_PIECE_BYTES);
  const fresh = await findExport(c.var.auth, c.env, row.id);
  return c.json(exportView(fresh));
});

exportRoutes.post("/:id/link", async (c) => {
  const row = await findExport(c.var.auth, c.env, c.req.param("id"));
  const now = Date.now();
  if (row.status !== "ready" || row.expiresAt === null || row.expiresAt <= now) {
    throw apiError(409, "export_not_ready");
  }
  const link = await signFileLink(c.env, row.id, now, "export");
  if (!link) throw apiError(503, "files_not_set_up");
  return c.json<ExportLinkResponse>(link);
});

export const teamDeletion = new Hono<AppEnv>();
teamDeletion.use("*", requireCan("delete_team"));

const deletionOf = (team: { deletionRequestedAt: number | null; deletionDueAt: number | null }) =>
  team.deletionRequestedAt !== null && team.deletionDueAt !== null
    ? { requestedAt: team.deletionRequestedAt, dueAt: team.deletionDueAt }
    : null;

teamDeletion.get("/", (c) =>
  c.json<TeamDeletionResponse>({ deletion: deletionOf(c.var.auth.team) }),
);

teamDeletion.post("/", async (c) => {
  const { confirm } = await parseJson(c, deleteTeamRequestSchema);
  const auth = c.var.auth;
  if (!confirmationMatches(confirm, auth.team.name)) throw apiError(400, "team_name_mismatch");
  if (auth.team.deletionDueAt !== null) throw apiError(409, "team_deleting");
  if (billingRunning(auth.team.billingStatus)) throw apiError(409, "billing_still_active");
  const db = getDb(c.env);
  const now = Date.now();
  const dueAt = deletionDue(now);
  await db.batch([
    db
      .update(teams)
      .set({
        deletionRequestedAt: now,
        deletionDueAt: dueAt,
        deletionRequestedBy: auth.member.id,
        changedAt: now,
      })
      .where(eq(teams.id, auth.team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: auth.team.id,
      actorId: auth.member.id,
      source: auditSource(auth),
      action: "team.deletion_requested",
      target: auth.team.id,
      at: now,
    }),
  ]);
  return c.json<TeamDeletionResponse>({ deletion: { requestedAt: now, dueAt } });
});

/** Undo, any time before the 30 days are up. */
teamDeletion.delete("/", async (c) => {
  const auth = c.var.auth;
  const now = Date.now();
  if (auth.team.deletionDueAt === null) return c.json<TeamDeletionResponse>({ deletion: null });
  if (auth.team.deletionDueAt <= now) throw apiError(409, "team_deleting");
  const db = getDb(c.env);
  await db.batch([
    db
      .update(teams)
      .set({
        deletionRequestedAt: null,
        deletionDueAt: null,
        deletionRequestedBy: null,
        changedAt: now,
      })
      .where(and(eq(teams.id, auth.team.id), gt(teams.deletionDueAt, now))),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: auth.team.id,
      actorId: auth.member.id,
      source: auditSource(auth),
      action: "team.deletion_undone",
      target: auth.team.id,
      at: now,
    }),
  ]);
  return c.json<TeamDeletionResponse>({ deletion: null });
});

/** Mounted beside the member routes, so its permission check is on the route itself and touches no other path. */
export const memberErase = new Hono<AppEnv>();

memberErase.post("/:id/erase", requireCan("erase_member"), async (c) => {
  const { confirm } = await parseJson(c, eraseMemberRequestSchema);
  const auth = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) throw apiError(404, "not_found");
  const db = getDb(c.env);
  const [target] = await db
    .select({
      id: members.id,
      name: members.name,
      status: members.status,
      erasedAt: members.erasedAt,
    })
    .from(members)
    .where(and(eq(members.id, id.data), eq(members.teamId, auth.team.id)));
  if (!target) throw apiError(404, "not_found");
  if (target.erasedAt !== null) return c.json({ ok: true });
  // Only someone who has left: removing details from a working member would break their sign-in mid-task.
  if (target.status !== "revoked" && target.status !== "ended")
    throw apiError(409, "erase_needs_removal");
  if (!confirmationMatches(confirm, target.name)) throw apiError(400, "erase_name_mismatch");
  const now = Date.now();
  await eraseMember(c.env, auth.team.id, target.id, now);
  // Ids only: the name that was there is exactly what was asked to go.
  await db.insert(auditLog).values({
    id: ulid(now),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action: "member.erased",
    target: target.id,
    targetKind: "member",
    targetId: target.id,
    at: now,
  });
  return c.json({ ok: true });
});
