import {
  addMemberRequestSchema,
  endOfIstDay,
  idSchema,
  type MemberCodeResponse,
  type MemberSummary,
  regenerateCodeRequestSchema,
} from "@tishu/shared";
import { and, asc, count, desc, eq, gt, inArray, isNull, ne } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { createMemberCode } from "../auth/member-codes";
import { requireAdmin } from "../auth/require";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  memberCodes,
  members as membersTable,
  pairingCodes,
  projectAccess,
  projects,
  pushSubscriptions,
  sessions,
  teams,
} from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

async function listSummaries(db: Db, teamId: string, now: number, onlyId?: string) {
  const inTeam = onlyId
    ? and(eq(membersTable.teamId, teamId), eq(membersTable.id, onlyId))
    : eq(membersTable.teamId, teamId);
  const [rows, access, devices, codes] = await Promise.all([
    db.select().from(membersTable).where(inTeam).orderBy(asc(membersTable.createdAt)),
    db
      .select({
        memberId: projectAccess.memberId,
        id: projects.id,
        name: projects.name,
      })
      .from(projectAccess)
      .innerJoin(projects, eq(projectAccess.projectId, projects.id))
      .where(and(eq(projectAccess.teamId, teamId), isNull(projects.archivedAt)))
      .orderBy(asc(projects.sort)),
    db
      .select({ memberId: sessions.memberId, n: count() })
      .from(sessions)
      .where(and(eq(sessions.teamId, teamId), gt(sessions.expiresAt, now)))
      .groupBy(sessions.memberId),
    db
      .select({ memberId: memberCodes.memberId, expiresAt: memberCodes.expiresAt })
      .from(memberCodes)
      .where(and(eq(memberCodes.teamId, teamId), isNull(memberCodes.usedAt)))
      .orderBy(desc(memberCodes.expiresAt)),
  ]);

  return rows.map((m): MemberSummary => ({
    id: m.id,
    name: m.name,
    email: m.email,
    role: m.role,
    status: m.status,
    endsOn: m.endsOn,
    projects: access.filter((a) => a.memberId === m.id).map((a) => ({ id: a.id, name: a.name })),
    deviceCount: devices.find((d) => d.memberId === m.id)?.n ?? 0,
    codeExpiresAt: codes.find((c) => c.memberId === m.id)?.expiresAt ?? null,
  }));
}

async function getSummary(db: Db, teamId: string, memberId: string, now: number) {
  const [summary] = await listSummaries(db, teamId, now, memberId);
  if (!summary) throw apiError(404, "not_found");
  return summary;
}

/** The target member, only if they belong to the signed-in admin's team. Anyone else's id is a plain 404. */
async function findTeamMember(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [member] = await db
    .select()
    .from(membersTable)
    .where(and(eq(membersTable.id, id.data), eq(membersTable.teamId, teamId)));
  if (!member) throw apiError(404, "not_found");
  return member;
}

export const members = new Hono<AppEnv>();

members.use("*", requireAdmin);

members.get("/", async (c) => {
  const { member, team } = c.var.auth;
  const summaries = await listSummaries(getDb(c.env), team.id, Date.now());
  return c.json({ youId: member.id, members: summaries });
});

members.get("/options", async (c) => {
  const { team } = c.var.auth;
  const rows = await getDb(c.env)
    .select({ id: projects.id, name: projects.name, parentId: projects.parentId })
    .from(projects)
    .where(and(eq(projects.teamId, team.id), isNull(projects.archivedAt)))
    .orderBy(asc(projects.sort));
  const parents = new Set(rows.map((p) => p.parentId));
  return c.json({
    teamName: team.name,
    teamCode: team.teamCode,
    // Branches like "KovaanOS" and "Labs" group the rest; access is given on the projects under them.
    projects: rows.filter((p) => !parents.has(p.id)).map(({ id, name }) => ({ id, name })),
  });
});

members.post("/", async (c) => {
  const { member: actor, team } = c.var.auth;
  const body = await parseJson(c, addMemberRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  const endsOn = body.endsOn ? endOfIstDay(body.endsOn) : null;
  if (endsOn !== null && endsOn < now) throw apiError(400, "bad_request");

  // Admins see everything, so project access only applies to other roles.
  const projectIds = body.role === "admin" ? [] : [...new Set(body.projectIds)];
  if (projectIds.length > 0) {
    const found = await db
      .select({ id: projects.id })
      .from(projects)
      .where(
        and(
          eq(projects.teamId, team.id),
          inArray(projects.id, projectIds),
          isNull(projects.archivedAt),
        ),
      );
    if (found.length !== projectIds.length) throw apiError(400, "bad_request");
  }

  const memberId = ulid(now);
  const code = await createMemberCode(
    c.env.CODE_PEPPER,
    { teamId: team.id, memberId },
    now,
    body.codeExpiresInHours,
  );

  await db.batch([
    db.insert(membersTable).values({
      id: memberId,
      teamId: team.id,
      name: body.name,
      email: body.email ?? null,
      role: body.role,
      endsOn,
      createdAt: now,
    }),
    db.insert(memberCodes).values(code.row),
    ...projectIds.map((projectId) =>
      db.insert(projectAccess).values({ teamId: team.id, memberId, projectId }),
    ),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: actor.id,
      action: "member.added",
      target: memberId,
      at: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);

  return c.json<MemberCodeResponse>(
    {
      member: await getSummary(db, team.id, memberId, now),
      code: code.code,
      teamCode: team.teamCode,
      expiresAt: code.expiresAt,
    },
    201,
  );
});

members.post("/:id/code", async (c) => {
  const { member: actor, team } = c.var.auth;
  const body = await parseJson(c, regenerateCodeRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));

  const code = await createMemberCode(
    c.env.CODE_PEPPER,
    { teamId: team.id, memberId: target.id },
    now,
    body.codeExpiresInHours,
  );

  await db.batch([
    // Only the newest code works.
    db
      .delete(memberCodes)
      .where(and(eq(memberCodes.memberId, target.id), isNull(memberCodes.usedAt))),
    db.insert(memberCodes).values(code.row),
    // A revoked member becomes invited again, so the new code can bring them back.
    ...(target.status === "revoked"
      ? [
          db
            .update(membersTable)
            .set({ status: "invited" as const })
            .where(eq(membersTable.id, target.id)),
        ]
      : []),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: actor.id,
      action: "code.regenerated",
      target: target.id,
      at: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);

  return c.json<MemberCodeResponse>({
    member: await getSummary(db, team.id, target.id, now),
    code: code.code,
    teamCode: team.teamCode,
    expiresAt: code.expiresAt,
  });
});

members.post("/:id/revoke", async (c) => {
  const { member: actor, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const target = await findTeamMember(db, team.id, c.req.param("id"));

  if (target.role === "admin") {
    const [otherAdmins] = await db
      .select({ n: count() })
      .from(membersTable)
      .where(
        and(
          eq(membersTable.teamId, team.id),
          eq(membersTable.role, "admin"),
          ne(membersTable.status, "revoked"),
          ne(membersTable.id, target.id),
        ),
      );
    if (!otherAdmins?.n) throw apiError(409, "last_admin");
  }

  await db.batch([
    db
      .update(membersTable)
      .set({ status: "revoked" as const })
      .where(eq(membersTable.id, target.id)),
    db.delete(pairingCodes).where(eq(pairingCodes.memberId, target.id)),
    db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, target.id)),
    db.delete(sessions).where(eq(sessions.memberId, target.id)),
    db
      .delete(memberCodes)
      .where(and(eq(memberCodes.memberId, target.id), isNull(memberCodes.usedAt))),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: actor.id,
      action: "member.revoked",
      target: target.id,
      at: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);

  return c.json({ ok: true });
});
