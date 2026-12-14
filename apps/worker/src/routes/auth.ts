import {
  DEFAULT_QUIET_HOURS,
  updatePreferencesRequestSchema,
  devSignInRequestSchema,
  type SignInResponse,
  type MeResponse,
} from "@tishu/shared";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { canAssignOthers, canCreateTasks, canEditPrompts } from "../auth/permissions";
import { loadAllowedProjectIds } from "../auth/access";
import { clearSessionCookie, newSession, setSessionCookie } from "../auth/sessions";
import { type Db, getDb } from "../db/client";
import { notifyAdmins, runtimeFor } from "../notify";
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
  const rows = await db
    .select({ id: projects.id, name: projects.name, sort: projects.sort })
    .from(projects)
    .where(and(eq(projects.teamId, teamId), inArray(projects.id, ids)));
  // Sorted here: D1 counts rows SQLite sorts as rows read, and this runs on every Home load.
  return rows.sort((a, b) => a.sort - b.sort).map(({ id, name }) => ({ id, name }));
}

/**
 * Step 1.05, local only: signs in as any invited or active member by email, so the app and its end-to-end tests work
 * before Google sign-in (step 1.06), which replaces this. On any other environment it doesn't exist: a plain 404.
 */
export const devSignIn = new Hono<AppEnv>();

devSignIn.post("/", async (c) => {
  if (c.env.ENVIRONMENT !== "local") throw apiError(404, "not_found");
  const body = await parseJson(c, devSignInRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  const rows = await db
    .select({ member: members, team: teams })
    .from(members)
    .innerJoin(teams, eq(members.teamId, teams.id))
    .where(and(eq(members.email, body.email), inArray(members.status, ["invited", "active"])));
  const row = rows[0];
  const ended = row?.member.endsOn != null && row.member.endsOn <= now;
  if (rows.length !== 1 || !row || ended) throw apiError(401, "unauthorized");
  const { member, team } = row;

  const session = await newSession({ teamId: team.id, memberId: member.id }, member.endsOn, now);
  const firstTime = member.status === "invited";
  await db.batch([
    db.insert(sessions).values(session.row),
    ...(firstTime
      ? [
          db.update(members).set({ status: "active" }).where(eq(members.id, member.id)),
          // Their row on the Team and Members screens just changed.
          db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
          db.insert(auditLog).values({
            id: ulid(now),
            teamId: team.id,
            actorId: member.id,
            action: "member.joined",
            target: member.id,
            at: now,
          }),
        ]
      : []),
  ]);
  if (firstTime) {
    await notifyAdmins(
      runtimeFor(c),
      { teamId: team.id, actorId: member.id },
      { kind: "joined", title: member.name, body: "joined the team", link: "/team" },
      now,
    );
  }

  setSessionCookie(c, session.token, session.expiresAt, now);
  return c.json<SignInResponse>({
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
      createTasks: canCreateTasks(c.var.auth),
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
