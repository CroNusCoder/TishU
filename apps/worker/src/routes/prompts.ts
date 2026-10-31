import { createPromptRequestSchema, idSchema, updatePromptRequestSchema } from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { Hono } from "hono";
import { ulid } from "ulid";
import { canEditPrompts } from "../auth/permissions";
import { getDb } from "../db/client";
import { prompts as promptsTable, promptVersions, teams } from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import type { AppEnv } from "../types";

const requirePromptEditor = createMiddleware<AppEnv>(async (c, next) => {
  if (!canEditPrompts(c.var.auth)) throw apiError(403, "forbidden");
  await next();
});

export const prompts = new Hono<AppEnv>();

// A thin API for now, so permissions can be enforced and tested. Step 12 adds the rest.

prompts.post("/", requirePromptEditor, async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, createPromptRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const id = ulid(now);

  await db.batch([
    db.insert(promptsTable).values({
      id,
      teamId: team.id,
      title: body.title,
      tag: body.tag ?? null,
      currentVersion: 1,
      createdAt: now,
    }),
    db.insert(promptVersions).values({
      id: ulid(now),
      teamId: team.id,
      promptId: id,
      version: 1,
      body: body.body,
      authorId: member.id,
      createdAt: now,
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ id }, 201);
});

prompts.patch("/:id", requirePromptEditor, async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, updatePromptRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) throw apiError(404, "not_found");
  const [prompt] = await db
    .select({ currentVersion: promptsTable.currentVersion })
    .from(promptsTable)
    .where(
      and(
        eq(promptsTable.id, id.data),
        eq(promptsTable.teamId, team.id),
        isNull(promptsTable.archivedAt),
      ),
    );
  if (!prompt) throw apiError(404, "not_found");

  const version = prompt.currentVersion + 1;
  await db.batch([
    db.insert(promptVersions).values({
      id: ulid(now),
      teamId: team.id,
      promptId: id.data,
      version,
      body: body.body,
      note: body.note ?? null,
      authorId: member.id,
      createdAt: now,
    }),
    db
      .update(promptsTable)
      .set({ currentVersion: version })
      .where(and(eq(promptsTable.id, id.data), eq(promptsTable.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ version });
});
