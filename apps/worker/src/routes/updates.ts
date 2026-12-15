import {
  createUpdateRequestSchema,
  idSchema,
  monthlyFactsQuerySchema,
  type MonthlyFactsResponse,
  saveUpdateRequestSchema,
  type UpdateDetail,
  updateFactSchema,
  type UpdatesResponse,
  zonedDay,
} from "@tishu/shared";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { z } from "zod";
import { requireCan } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import { auditLog, members, teamUpdates } from "../db/schema";
import { apiError, parseJson, parseQuery } from "../lib/http";
import { monthFacts } from "../lib/updates";
import { auditSource, type AppEnv, type AuthContext } from "../types";

// Step 4.08: monthly updates, kept per team. Owners and admins only; anyone else gets 404, as if there were none.

export const updateRoutes = new Hono<AppEnv>();
updateRoutes.use("*", requireCan("manage_updates"));

/** Kept per team; plenty for years of monthly updates to three audiences. */
const LIST_MAX = 100;

type Row = typeof teamUpdates.$inferSelect;

async function namesOf(db: Db, teamId: string, ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (unique.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ id: members.id, name: members.name })
    .from(members)
    .where(and(eq(members.teamId, teamId), inArray(members.id, unique)));
  return new Map(rows.map((row) => [row.id, row.name]));
}

const summaryOf = (row: Row, names: Map<string, string>) => ({
  id: row.id,
  month: row.month,
  audience: row.audience,
  updatedAt: row.updatedAt,
  updatedBy: row.updatedBy ? (names.get(row.updatedBy) ?? "Someone who has left") : null,
});

async function detailOf(db: Db, auth: AuthContext, row: Row): Promise<UpdateDetail> {
  const names = await namesOf(db, auth.team.id, [row.updatedBy]);
  const facts = z.array(updateFactSchema).safeParse(row.facts);
  return { ...summaryOf(row, names), bodyMd: row.bodyMd, facts: facts.success ? facts.data : [] };
}

async function findUpdate(db: Db, auth: AuthContext, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [row] = await db
    .select()
    .from(teamUpdates)
    .where(and(eq(teamUpdates.id, id.data), eq(teamUpdates.teamId, auth.team.id)));
  if (!row) throw apiError(404, "not_found");
  return row;
}

/** A month in the future has no facts yet. */
function assertNotFuture(month: string, timeZone: string, now: number) {
  if (month > zonedDay(now, timeZone).slice(0, 7)) throw apiError(400, "month_in_future");
}

async function audit(db: Db, auth: AuthContext, action: string, targetId: string, at: number) {
  await db.insert(auditLog).values({
    id: ulid(at),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action,
    targetKind: "team_update",
    targetId,
    at,
  });
}

updateRoutes.get("/", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const rows = await db
    .select()
    .from(teamUpdates)
    .where(eq(teamUpdates.teamId, auth.team.id))
    .orderBy(desc(teamUpdates.month), desc(teamUpdates.updatedAt))
    .limit(LIST_MAX);
  const names = await namesOf(
    db,
    auth.team.id,
    rows.map((row) => row.updatedBy),
  );
  return c.json<UpdatesResponse>({ updates: rows.map((row) => summaryOf(row, names)) });
});

/** The facts a month's update can use, without AI: the owner can write from them by hand. */
updateRoutes.get("/facts", async (c) => {
  const auth = c.var.auth;
  const { month } = parseQuery(c, monthlyFactsQuerySchema);
  const now = Date.now();
  assertNotFuture(month, auth.team.timezone, now);
  const facts = await monthFacts(getDb(c.env), auth.team, month, now);
  return c.json<MonthlyFactsResponse>({ month, facts });
});

/** Saves an update, with the month's facts as they stand now, so its numbers can be checked later. */
updateRoutes.post("/", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const body = await parseJson(c, createUpdateRequestSchema);
  const now = Date.now();
  assertNotFuture(body.month, auth.team.timezone, now);
  const facts = await monthFacts(db, auth.team, body.month, now);
  const [row] = await db
    .insert(teamUpdates)
    .values({
      id: ulid(now),
      teamId: auth.team.id,
      month: body.month,
      audience: body.audience,
      bodyMd: body.bodyMd,
      facts,
      createdBy: auth.member.id,
      createdAt: now,
      updatedBy: auth.member.id,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("The update wasn't saved");
  await audit(db, auth, "team_update.created", row.id, now);
  return c.json<UpdateDetail>(await detailOf(db, auth, row), 201);
});

updateRoutes.get("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  return c.json<UpdateDetail>(
    await detailOf(db, auth, await findUpdate(db, auth, c.req.param("id"))),
  );
});

updateRoutes.put("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const row = await findUpdate(db, auth, c.req.param("id"));
  const { bodyMd } = await parseJson(c, saveUpdateRequestSchema);
  const now = Date.now();
  const [saved] = await db
    .update(teamUpdates)
    .set({ bodyMd, updatedBy: auth.member.id, updatedAt: now })
    .where(and(eq(teamUpdates.id, row.id), eq(teamUpdates.teamId, auth.team.id)))
    .returning();
  if (!saved) throw apiError(404, "not_found");
  await audit(db, auth, "team_update.saved", row.id, now);
  return c.json<UpdateDetail>(await detailOf(db, auth, saved));
});

updateRoutes.delete("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const row = await findUpdate(db, auth, c.req.param("id"));
  const now = Date.now();
  await db
    .delete(teamUpdates)
    .where(and(eq(teamUpdates.id, row.id), eq(teamUpdates.teamId, auth.team.id)));
  await audit(db, auth, "team_update.deleted", row.id, now);
  return c.json({ ok: true });
});
