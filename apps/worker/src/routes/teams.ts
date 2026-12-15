import {
  type CreateTeamResponse,
  createTeamRequestSchema,
  type LeaveTeamResponse,
  type MyTeamsResponse,
  type SetupChecklistResponse,
  switchTeamRequestSchema,
  transferOwnershipRequestSchema,
} from "@tishu/shared";
import { and, eq, ne } from "drizzle-orm";
import { getCookie } from "hono/cookie";
import { Hono } from "hono";
import { ulid } from "ulid";
import { ensure, requireCan } from "../auth/permissions";
import { clearSessionCookie, readToken, SESSION_COOKIE, setSessionCookie } from "../auth/sessions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, pushSubscriptions, sessions, teams, users } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import { log } from "../lib/log";
import { clientIp } from "../lib/rate-limit";
import {
  createTeam,
  creationBlock,
  liveTeamsOf,
  otherOwners,
  setupChecklist,
  switchSession,
} from "../lib/teams";
import type { AppEnv, AuthContext } from "../types";
import { sessionProvider, teamAllows } from "../auth/sign-in-policy";

/**
 * Step 5.01: `/api/teams`, the signed-in person's teams. Everything here acts on the person's own account and their
 * own memberships; the one team-wide change is handing ownership on, which only an owner may do.
 */
export const teamRoutes = new Hono<AppEnv>();

/** Their account, never the connector's: Claude can't create, switch or leave teams for anyone. */
function account(auth: AuthContext) {
  if (auth.via) throw apiError(404, "not_found");
  return { userId: auth.userId, sessionId: auth.sessionId, signInMethodId: auth.signInMethodId };
}

async function accountUser(db: Db, userId: string) {
  const [user] = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, userId));
  if (!user) throw apiError(401, "unauthorized");
  return user;
}

/** The token on this request when it came as the cookie, so a switch can renew the cookie's lifetime. */
const cookieToken = (c: Parameters<typeof readToken>[0]) => {
  const token = getCookie(c, SESSION_COOKIE);
  return token !== undefined && token === readToken(c) ? token : null;
};

teamRoutes.get("/", async (c) => {
  const auth = c.var.auth;
  const { userId } = account(auth);
  const db = getDb(c.env);
  const [rows, user] = await Promise.all([
    liveTeamsOf(db, userId, Date.now()),
    accountUser(db, userId),
  ]);
  const blocked = await creationBlock(db, c.env, user);
  return c.json<MyTeamsResponse>({
    teams: rows.map(({ team, member }) => ({
      id: team.id,
      name: team.name,
      role: member.role,
      current: team.id === auth.team.id,
    })),
    canCreate: blocked === null,
    blocked,
  });
});

teamRoutes.post("/", async (c) => {
  const { userId } = account(c.var.auth);
  const db = getDb(c.env);
  const now = Date.now();
  const body = await parseJson(c, createTeamRequestSchema);
  const user = await accountUser(db, userId);
  const blocked = await creationBlock(db, c.env, user);
  if (blocked) throw apiError(403, blocked);
  const created = await createTeam(
    db,
    { user, team: body, ip: clientIp(c), newSessionFor: null },
    now,
  );
  // This device moves to the new team, as a switch would.
  const { sessionId, signInMethodId } = account(c.var.auth);
  const switched = await switchSession(
    db,
    { id: sessionId, userId, signInMethodId },
    created.teamId,
    now,
  );
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.sessionId, sessionId));
  const token = cookieToken(c);
  if (token !== null) setSessionCookie(c, token, switched.expiresAt, now);
  log.info("team created", { via: "switcher" });
  return c.json<CreateTeamResponse>({ ok: true, teamId: created.teamId }, 201);
});

teamRoutes.post("/switch", async (c) => {
  const { userId, sessionId, signInMethodId } = account(c.var.auth);
  const { teamId } = await parseJson(c, switchTeamRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  if (teamId === c.var.auth.team.id) return c.json({ ok: true });
  const switched = await switchSession(db, { id: sessionId, userId, signInMethodId }, teamId, now);
  await db.delete(pushSubscriptions).where(eq(pushSubscriptions.sessionId, sessionId));
  const token = cookieToken(c);
  if (token !== null) setSessionCookie(c, token, switched.expiresAt, now);
  return c.json({ ok: true });
});

teamRoutes.post("/leave", async (c) => {
  const auth = c.var.auth;
  const { userId, sessionId, signInMethodId } = account(auth);
  const db = getDb(c.env);
  const now = Date.now();
  const { member, team } = auth;
  if (member.role === "owner" && (await otherOwners(db, team.id, member.id)) === 0) {
    throw apiError(409, "sole_owner");
  }
  await db.batch([
    db
      .update(members)
      .set({ status: "ended", endsOn: now })
      .where(and(eq(members.id, member.id), eq(members.teamId, team.id))),
    db.delete(pushSubscriptions).where(eq(pushSubscriptions.memberId, member.id)),
    // Their other devices in this team are signed out; this one moves on below.
    db.delete(sessions).where(and(eq(sessions.memberId, member.id), ne(sessions.id, sessionId))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: member.id,
      action: "member.left",
      target: member.id,
      at: now,
    }),
  ]);

  // Step 5.03: this device moves on only to a team that allows the way it signed in.
  const provider = await sessionProvider(db, signInMethodId);
  const next = (await liveTeamsOf(db, userId, now)).find((row) => teamAllows(row.team, provider));
  if (next) {
    const switched = await switchSession(
      db,
      { id: sessionId, userId, signInMethodId },
      next.team.id,
      now,
    );
    const token = cookieToken(c);
    if (token !== null) setSessionCookie(c, token, switched.expiresAt, now);
    return c.json<LeaveTeamResponse>({ ok: true, next: "team" });
  }
  await db.delete(sessions).where(eq(sessions.id, sessionId));
  clearSessionCookie(c);
  return c.json<LeaveTeamResponse>({ ok: true, next: "signed_out" });
});

teamRoutes.post("/transfer", async (c) => {
  const auth = c.var.auth;
  account(auth);
  await ensure(auth, "transfer_ownership", {}, 404);
  const { memberId } = await parseJson(c, transferOwnershipRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const { member: actor, team } = auth;
  if (memberId === actor.id) throw apiError(409, "not_yourself");
  const [target] = await db
    .select()
    .from(members)
    .where(and(eq(members.id, memberId), eq(members.teamId, team.id)));
  if (!target) throw apiError(404, "not_found");
  const live = target.status === "active" && (target.endsOn === null || target.endsOn > now);
  if (!live || target.userId === null || target.role === "guest") {
    throw apiError(409, "not_eligible");
  }
  // One batch, so there is never a moment with no owner or with the hand-over half done.
  await db.batch([
    db
      .update(members)
      .set({ role: "owner" })
      .where(and(eq(members.id, target.id), eq(members.teamId, team.id))),
    db
      .update(members)
      .set({ role: "admin" })
      .where(and(eq(members.id, actor.id), eq(members.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: actor.id,
      action: "team.ownership_transferred",
      target: target.id,
      at: now,
    }),
  ]);
  return c.json({ ok: true });
});

teamRoutes.get("/checklist", requireCan("see_setup_checklist"), async (c) => {
  return c.json<SetupChecklistResponse>({
    checklist: await setupChecklist(getDb(c.env), c.var.auth.team.id),
  });
});

teamRoutes.post("/checklist/dismiss", requireCan("see_setup_checklist"), async (c) => {
  const teamId = c.var.auth.team.id;
  const db = getDb(c.env);
  const now = Date.now();
  const [row] = await db.select({ setup: teams.setup }).from(teams).where(eq(teams.id, teamId));
  if (row?.setup && row.setup.dismissedAt === null) {
    await db
      .update(teams)
      .set({ setup: { ...row.setup, dismissedAt: now }, changedAt: now })
      .where(eq(teams.id, teamId));
  }
  return c.json({ ok: true });
});
