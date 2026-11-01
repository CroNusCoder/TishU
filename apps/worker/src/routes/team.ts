import { type TeamResponse, updateSettingsRequestSchema } from "@tishu/shared";
import { and, asc, eq, ne } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { requireAdmin } from "../auth/require";
import { getDb } from "../db/client";
import { auditLog, members, teams, pushSubscriptions } from "../db/schema";
import { parseJson } from "../lib/http";
import type { AppEnv } from "../types";

export const team = new Hono<AppEnv>();

team.get("/", async (c) => {
  const { member, team: current } = c.var.auth;
  const rows = await getDb(c.env)
    .select({ id: members.id, name: members.name, role: members.role, status: members.status })
    .from(members)
    .where(and(eq(members.teamId, current.id), ne(members.status, "revoked")))
    .orderBy(asc(members.createdAt), asc(members.id));
  const ownerId = rows.find((m) => m.role === "admin")?.id;
  const subscribed = await getDb(c.env)
    .selectDistinct({ memberId: pushSubscriptions.memberId })
    .from(pushSubscriptions)
    .where(eq(pushSubscriptions.teamId, current.id));

  return c.json<TeamResponse>({
    name: current.name,
    teamCode: member.role === "admin" ? current.teamCode : null,
    settings: {
      internsCanEditPrompts: current.internsCanEditPrompts,
      internsCanAssign: current.internsCanAssign,
    },
    youId: member.id,
    members: rows.map((m) => ({
      id: m.id,
      name: m.name,
      role: m.role,
      isOwner: m.id === ownerId,
      joined: m.status === "active",
      notificationsOn: subscribed.some((s) => s.memberId === m.id),
    })),
  });
});

team.patch("/settings", requireAdmin, async (c) => {
  const { member, team: current } = c.var.auth;
  const body = await parseJson(c, updateSettingsRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  await db.batch([
    db
      .update(teams)
      .set({ ...body, changedAt: now })
      .where(eq(teams.id, current.id)),
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: current.id,
      actorId: member.id,
      action: "settings.changed",
      target: JSON.stringify(body),
      at: now,
    }),
  ]);
  return c.json({ ok: true });
});
