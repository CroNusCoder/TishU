import {
  type DevicesResponse,
  type PushStatusResponse,
  subscribeRequestSchema,
} from "@tishu/shared";
import { and, desc, eq, gt, ne, or } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { clearSessionCookie } from "../auth/sessions";
import { getDb } from "../db/client";
import { auditLog, pushSubscriptions, sessions, teams } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

/**
 * Step 1.07: adding a device is signing in with Google on it, so a device is a session. A person sees and signs out
 * only their own: every query here is limited to the signed-in user.
 */
export const devices = new Hono<AppEnv>();

devices.get("/", async (c) => {
  const { sessionId, userId } = c.var.auth;
  const now = Date.now();
  const rows = await getDb(c.env)
    .select({
      id: sessions.id,
      label: sessions.deviceName,
      lastSeenAt: sessions.lastSeenAt,
      createdAt: sessions.createdAt,
      teamName: teams.name,
    })
    .from(sessions)
    .innerJoin(teams, eq(sessions.teamId, teams.id))
    .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
    .orderBy(desc(sessions.lastSeenAt), desc(sessions.id))
    .limit(100);
  return c.json<DevicesResponse>({
    devices: rows.map((row) => ({ ...row, current: row.id === sessionId })),
  });
});

/** Signs out everywhere but this device. */
devices.post("/sign-out-others", async (c) => {
  const { member, sessionId, team, userId } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const gone = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), ne(sessions.id, sessionId)))
    .returning({ id: sessions.id });
  await db.batch([
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: member.id,
      action: "device.signed_out_others",
      target: member.id,
      detail: { count: gone.length },
      at: now,
    }),
  ]);
  return c.json({ ok: true, signedOut: gone.length });
});

devices.get("/push", async (c) => {
  const { sessionId, team } = c.var.auth;
  const [row] = await getDb(c.env)
    .select({ id: pushSubscriptions.id })
    .from(pushSubscriptions)
    .where(and(eq(pushSubscriptions.sessionId, sessionId), eq(pushSubscriptions.teamId, team.id)));
  return c.json<PushStatusResponse>({
    // No private key means this environment can't send yet, so don't offer it.
    publicKey: c.env.VAPID_PRIVATE_KEY ? (c.env.VAPID_PUBLIC_KEY ?? null) : null,
    subscribed: row !== undefined,
  });
});

devices.post("/", async (c) => {
  const { member, sessionId, team } = c.var.auth;
  const body = await parseJson(c, subscribeRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  await db.batch([
    // One per browser. A browser handed to someone else stops alerting the first person.
    db
      .delete(pushSubscriptions)
      .where(
        and(
          eq(pushSubscriptions.teamId, team.id),
          or(
            eq(pushSubscriptions.sessionId, sessionId),
            eq(pushSubscriptions.endpoint, body.endpoint),
          ),
        ),
      ),
    db.insert(pushSubscriptions).values({
      id: ulid(now),
      teamId: team.id,
      memberId: member.id,
      sessionId,
      platform: "web",
      endpoint: body.endpoint,
      p256dh: body.keys.p256dh,
      auth: body.keys.auth,
      appVersion: body.appVersion ?? null,
      createdAt: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ ok: true }, 201);
});

devices.delete("/", async (c) => {
  const { sessionId, team } = c.var.auth;
  const db = getDb(c.env);
  await db.batch([
    db
      .delete(pushSubscriptions)
      .where(
        and(eq(pushSubscriptions.sessionId, sessionId), eq(pushSubscriptions.teamId, team.id)),
      ),
    db.update(teams).set({ changedAt: Date.now() }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ ok: true });
});

/** Signs out one of their devices. Someone else's, or one that isn't there, is the same 404. */
devices.delete("/:id", async (c) => {
  const { member, sessionId, team, userId } = c.var.auth;
  const id = c.req.param("id");
  const db = getDb(c.env);
  const now = Date.now();
  const [gone] = await db
    .delete(sessions)
    .where(and(eq(sessions.id, id), eq(sessions.userId, userId)))
    .returning({ id: sessions.id });
  if (!gone) throw apiError(404, "not_found");
  await db.batch([
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      actorId: member.id,
      action: "device.signed_out",
      target: member.id,
      at: now,
    }),
  ]);
  if (id === sessionId) clearSessionCookie(c);
  return c.json({ ok: true });
});
