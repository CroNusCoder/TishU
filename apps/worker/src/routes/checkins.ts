import { checkinRequestSchema, istDay } from "@tishu/shared";
import { Hono } from "hono";
import { ulid } from "ulid";
import { getDb } from "../db/client";
import { checkins as checkinsTable } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

export const checkins = new Hono<AppEnv>();

// A thin API for now, so permissions can be enforced and tested. Step 19 adds the rest.

checkins.post("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const body = await parseJson(c, checkinRequestSchema);
  if (!(await allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");

  const now = Date.now();
  const day = istDay(now);
  const fields = {
    projectId: body.projectId,
    done: body.done ?? null,
    blocked: body.blocked ?? null,
    next: body.next ?? null,
  };
  await getDb(c.env)
    .insert(checkinsTable)
    .values({ id: ulid(now), teamId: team.id, memberId: member.id, day, createdAt: now, ...fields })
    .onConflictDoUpdate({ target: [checkinsTable.memberId, checkinsTable.day], set: fields });
  return c.json({ day }, 201);
});
