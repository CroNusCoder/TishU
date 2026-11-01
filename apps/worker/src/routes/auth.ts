import {
  DEFAULT_QUIET_HOURS,
  updatePreferencesRequestSchema,
  joinRequestSchema,
  type JoinResponse,
  type MeResponse,
  normalizeMemberCode,
  normalizeTeamCode,
} from "@tishu/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { canAssignOthers, canEditPrompts } from "../auth/permissions";
import { loadAllowedProjectIds } from "../auth/access";
import { consumeMemberCode } from "../auth/member-codes";
import { clearSessionCookie, newSession, setSessionCookie } from "../auth/sessions";
import {
  clearOldAttempts,
  giveBackAttempts,
  ipRule,
  takeAttempt,
  teamRule,
} from "../auth/throttle";
import { type Db, getDb } from "../db/client";
import { notify, runtimeFor } from "../notify";
import {
  auditLog,
  members,
  pairingCodes,
  projects,
  pushSubscriptions,
  sessions,
  teams,
} from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

async function projectNames(db: Db, teamId: string, ids: string[]) {
  if (ids.length === 0) return [];
  return db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.teamId, teamId), inArray(projects.id, ids)))
    .orderBy(asc(projects.sort));
}

// The same answer for a wrong team code, wrong member code, expired code or used code.
const INVALID_CODES = "invalid_codes";

export const join = new Hono<AppEnv>();

join.post("/", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  const ip = ipRule("join", c.req.header("cf-connecting-ip") ?? "unknown");

  const body = await parseJson(c, joinRequestSchema);
  if (!(await takeAttempt(db, ip, now))) throw apiError(429, "too_many_attempts");

  const memberCode = normalizeMemberCode(body.memberCode);
  const [team] = await db
    .select()
    .from(teams)
    .where(eq(teams.teamCode, normalizeTeamCode(body.teamCode)));

  if (!team || !memberCode) {
    await clearOldAttempts(db, now);
    throw apiError(401, INVALID_CODES);
  }

  const teamThrottle = teamRule(team.id);
  if (!(await takeAttempt(db, teamThrottle, now))) {
    await giveBackAttempts(db, [ip], now);
    throw apiError(429, "too_many_attempts");
  }

  const memberId = await consumeMemberCode(db, c.env.CODE_PEPPER, team.id, memberCode, now);
  const [member] = memberId
    ? await db
        .select()
        .from(members)
        .where(and(eq(members.id, memberId), eq(members.teamId, team.id)))
    : [];

  const ended = member?.endsOn != null && member.endsOn <= now;
  if (!member || member.status === "revoked" || ended) {
    await clearOldAttempts(db, now);
    throw apiError(401, INVALID_CODES);
  }

  await giveBackAttempts(db, [ip, teamThrottle], now);

  const session = await newSession(
    { teamId: team.id, memberId: member.id },
    member.endsOn,
    now,
    body.deviceName ?? null,
  );
  await db.batch([
    db.update(members).set({ status: "active" }).where(eq(members.id, member.id)),
    // Their row on the Team and Members screens just changed.
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    db.insert(sessions).values(session.row),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: member.id,
      action: "member.joined",
      target: member.id,
      at: now,
    }),
  ]);

  const admins = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(eq(members.teamId, team.id), eq(members.role, "admin"), eq(members.status, "active")),
    );
  await notify(
    runtimeFor(c),
    { teamId: team.id, actorId: member.id, memberIds: admins.map((admin) => admin.id) },
    { kind: "joined", title: member.name, body: "joined the team", link: "/team" },
    now,
  );

  setSessionCookie(c, session.token, session.expiresAt, now);
  return c.json<JoinResponse>({
    member: { id: member.id, name: member.name, role: member.role, endsOn: member.endsOn },
    team: { name: team.name },
    projects: await projectNames(db, team.id, await loadAllowedProjectIds(db, member, team.id)),
  });
});

export const me = new Hono<AppEnv>();

me.get("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  return c.json<MeResponse>({
    member: { id: member.id, name: member.name, role: member.role, endsOn: member.endsOn },
    team: { name: team.name },
    projects: await projectNames(getDb(c.env), team.id, await allowedProjectIds()),
    can: {
      assignOthers: canAssignOthers(c.var.auth),
      editPrompts: canEditPrompts(c.var.auth),
    },
    preferences: {
      summary: member.notifySummary,
      taskDone: member.notifyDone,
      overdue: member.notifyOverdue,
      quietHours: member.quietHours ?? DEFAULT_QUIET_HOURS,
    },
  });
});

me.patch("/preferences", async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, updatePreferencesRequestSchema);
  await getDb(c.env)
    .update(members)
    .set({
      ...(body.summary !== undefined && { notifySummary: body.summary }),
      ...(body.taskDone !== undefined && { notifyDone: body.taskDone }),
      ...(body.overdue !== undefined && { notifyOverdue: body.overdue }),
      ...(body.quietHours !== undefined && { quietHours: body.quietHours }),
    })
    .where(and(eq(members.id, member.id), eq(members.teamId, team.id)));
  return c.json({ ok: true });
});

export const logout = new Hono<AppEnv>();

logout.post("/", async (c) => {
  await getDb(c.env).delete(sessions).where(eq(sessions.id, c.var.auth.sessionId));
  clearSessionCookie(c);
  return c.json({ ok: true });
});

logout.post("/all", async (c) => {
  const { member, team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  await db.batch([
    // A pairing code made on a lost device would otherwise let it straight back in.
    db.delete(pairingCodes).where(eq(pairingCodes.memberId, member.id)),
    db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, member.id)),
    db.delete(sessions).where(eq(sessions.memberId, member.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: member.id,
      action: "sessions.ended",
      target: member.id,
      at: now,
    }),
  ]);
  clearSessionCookie(c);
  return c.json({ ok: true });
});
