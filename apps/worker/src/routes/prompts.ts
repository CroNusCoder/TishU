import {
  createPromptRequestSchema,
  firstTimeRate,
  idSchema,
  type ListPromptsResponse,
  type PromptDetail,
  restorePromptRequestSchema,
  saveAnswersRequestSchema,
  updatePromptRequestSchema,
} from "@tishu/shared";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { Hono } from "hono";
import { ulid } from "ulid";
import { inIds } from "../auth/access";
import { allowed, ensure } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  members,
  promptAnswers,
  prompts as promptsTable,
  promptVersions,
  tasks,
  teams,
} from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import { loadPromptResults, NO_RESULTS } from "../prompt-results";
import { addToSearch, promptSearchText, removeFromSearch } from "../search";
import { auditSource, type AppEnv, type AuthContext } from "../types";

const MAX_PROMPTS = 200;
const MAX_VERSIONS = 100;

const requirePromptEditor = createMiddleware<AppEnv>(async (c, next) => {
  await ensure(c.var.auth, "edit_prompts");
  await next();
});

const touchTeam = (db: Db, teamId: string, now: number) =>
  db.update(teams).set({ changedAt: now }).where(eq(teams.id, teamId));

/** Step 3.01: prompt changes are audited, so a change made through the Claude connector is on record. */
const audit = (
  db: Db,
  auth: AuthContext,
  action: "prompt.created" | "prompt.updated" | "prompt.restored",
  promptId: string,
  at: number,
  detail?: Record<string, unknown>,
) =>
  db.insert(auditLog).values({
    id: ulid(at),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action,
    targetKind: "prompt",
    targetId: promptId,
    detail,
    at,
  });

/** A prompt's fixed fields and its current version. Every prompt on a team is visible to everyone on it. */
function selectPrompts(db: Db, teamId: string, id?: string) {
  return db
    .select({
      id: promptsTable.id,
      title: promptsTable.title,
      tag: promptsTable.tag,
      currentVersion: promptsTable.currentVersion,
      currentVersionId: promptVersions.id,
      body: promptVersions.body,
      authorId: promptVersions.authorId,
      authorName: members.name,
      updatedAt: promptVersions.createdAt,
    })
    .from(promptsTable)
    .innerJoin(
      promptVersions,
      and(
        eq(promptVersions.promptId, promptsTable.id),
        eq(promptVersions.version, promptsTable.currentVersion),
      ),
    )
    .innerJoin(members, eq(members.id, promptVersions.authorId))
    .where(
      and(
        eq(promptsTable.teamId, teamId),
        isNull(promptsTable.archivedAt),
        id ? eq(promptsTable.id, id) : undefined,
      ),
    );
}

async function findPrompt(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [prompt] = await db
    .select({
      id: promptsTable.id,
      title: promptsTable.title,
      tag: promptsTable.tag,
      currentVersion: promptsTable.currentVersion,
    })
    .from(promptsTable)
    .where(
      and(
        eq(promptsTable.id, id.data),
        eq(promptsTable.teamId, teamId),
        isNull(promptsTable.archivedAt),
      ),
    );
  if (!prompt) throw apiError(404, "not_found");
  return prompt;
}

async function loadBody(db: Db, teamId: string, promptId: string, version: number) {
  const [row] = await db
    .select({ body: promptVersions.body })
    .from(promptVersions)
    .where(
      and(
        eq(promptVersions.promptId, promptId),
        eq(promptVersions.version, version),
        eq(promptVersions.teamId, teamId),
      ),
    );
  return row?.body;
}

export const prompts = new Hono<AppEnv>();

// Prompts are the whole team's, and guests see only what they're given (fixed decision 7, Gate C). A guest's library
// lists none, and every other prompt address is 404 to them.
prompts.use("*", async (c, next) => {
  if (await allowed(c.var.auth, "see_team_library")) return next();
  if (c.req.method === "GET" && c.req.path === "/api/prompts") {
    return c.json<ListPromptsResponse>({ prompts: [] });
  }
  throw apiError(404, "not_found");
});

prompts.get("/", async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const db = getDb(c.env);
  const [rows, results] = await Promise.all([
    selectPrompts(db, team.id)
      .orderBy(asc(promptsTable.title), asc(promptsTable.id))
      .limit(MAX_PROMPTS),
    loadPromptResults(db, team.id, await allowedProjectIds(), { currentOnly: true }),
  ]);
  return c.json<ListPromptsResponse>({
    prompts: rows.map((row) => ({
      ...row,
      firstTimeRate: firstTimeRate(results.get(row.currentVersionId) ?? NO_RESULTS),
    })),
  });
});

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
      via: c.var.auth.via,
      createdAt: now,
    }),
    addToSearch(db, {
      kind: "prompt",
      refId: id,
      teamId: team.id,
      projectId: null,
      text: promptSearchText({ title: body.title, tag: body.tag ?? null, body: body.body }),
    }),
    touchTeam(db, team.id, now),
    audit(db, c.var.auth, "prompt.created", id, now),
  ]);
  return c.json({ id }, 201);
});

prompts.get("/:id", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const db = getDb(c.env);
  const found = await findPrompt(db, team.id, c.req.param("id"));

  const allowed = await allowedProjectIds();
  const [[summary], versions, [answers], [used], results] = await Promise.all([
    selectPrompts(db, team.id, found.id),
    db
      .select({
        id: promptVersions.id,
        version: promptVersions.version,
        body: promptVersions.body,
        note: promptVersions.note,
        authorId: promptVersions.authorId,
        authorName: members.name,
        createdAt: promptVersions.createdAt,
        via: promptVersions.via,
      })
      .from(promptVersions)
      .innerJoin(members, eq(members.id, promptVersions.authorId))
      .where(and(eq(promptVersions.promptId, found.id), eq(promptVersions.teamId, team.id)))
      .orderBy(desc(promptVersions.version))
      .limit(MAX_VERSIONS),
    db
      .select({ values: promptAnswers.values })
      .from(promptAnswers)
      .where(
        and(
          eq(promptAnswers.memberId, member.id),
          eq(promptAnswers.promptId, found.id),
          eq(promptAnswers.teamId, team.id),
        ),
      ),
    db
      .select({ count: sql<number>`COUNT(*)` })
      .from(tasks)
      .innerJoin(promptVersions, eq(promptVersions.id, tasks.promptVersionId))
      .where(
        and(
          eq(promptVersions.promptId, found.id),
          eq(tasks.teamId, team.id),
          isNull(tasks.archivedAt),
          // Only tasks this member could open, so the count can't hint at other projects.
          inIds(tasks.projectId, allowed),
        ),
      ),
    loadPromptResults(db, team.id, allowed, { promptId: found.id }),
  ]);
  if (!summary) throw apiError(404, "not_found");

  return c.json<PromptDetail>({
    ...summary,
    firstTimeRate: firstTimeRate(results.get(summary.currentVersionId) ?? NO_RESULTS),
    versions: versions.map((version) => ({
      ...version,
      results: results.get(version.id) ?? NO_RESULTS,
    })),
    usedInTasks: used?.count ?? 0,
    answers: answers?.values ?? null,
  });
});

prompts.patch("/:id", requirePromptEditor, async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, updatePromptRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const prompt = await findPrompt(db, team.id, c.req.param("id"));

  // Each edit of the text makes a version. Saving the same text, or only a new title or tag, doesn't.
  const currentBody = await loadBody(db, team.id, prompt.id, prompt.currentVersion);
  const textChanged = body.body !== undefined && body.body !== currentBody;
  const version = textChanged ? prompt.currentVersion + 1 : prompt.currentVersion;

  const updatePrompt = db
    .update(promptsTable)
    .set({
      currentVersion: version,
      ...(body.title !== undefined && { title: body.title }),
      ...(body.tag !== undefined && { tag: body.tag }),
    })
    .where(and(eq(promptsTable.id, prompt.id), eq(promptsTable.teamId, team.id)));

  // Replaced each time, as a title or tag is searched as well as the text.
  const removeOld = removeFromSearch(db, prompt.id);
  const addNew = addToSearch(db, {
    kind: "prompt",
    refId: prompt.id,
    teamId: team.id,
    projectId: null,
    text: promptSearchText({
      title: body.title ?? prompt.title,
      tag: body.tag === undefined ? prompt.tag : body.tag,
      body: body.body ?? currentBody ?? "",
    }),
  });

  if (textChanged) {
    await db.batch([
      db.insert(promptVersions).values({
        id: ulid(now),
        teamId: team.id,
        promptId: prompt.id,
        version,
        body: body.body ?? "",
        note: body.note ?? null,
        authorId: member.id,
        via: c.var.auth.via,
        createdAt: now,
      }),
      updatePrompt,
      removeOld,
      addNew,
      touchTeam(db, team.id, now),
      audit(db, c.var.auth, "prompt.updated", prompt.id, now, { version }),
    ]);
  } else {
    await db.batch([
      updatePrompt,
      removeOld,
      addNew,
      touchTeam(db, team.id, now),
      audit(db, c.var.auth, "prompt.updated", prompt.id, now),
    ]);
  }
  return c.json({ version });
});

/**
 * Restoring copies an old version into a new one, so history only ever grows, and tasks keep the exact wording they were
 * assigned with.
 */
prompts.post("/:id/restore", requirePromptEditor, async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, restorePromptRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const prompt = await findPrompt(db, team.id, c.req.param("id"));
  if (body.version === prompt.currentVersion) throw apiError(400, "bad_request");

  const oldBody = await loadBody(db, team.id, prompt.id, body.version);
  if (oldBody === undefined) throw apiError(404, "not_found");

  const version = prompt.currentVersion + 1;
  await db.batch([
    db.insert(promptVersions).values({
      id: ulid(now),
      teamId: team.id,
      promptId: prompt.id,
      version,
      body: oldBody,
      note: `Restored v${body.version}`,
      authorId: member.id,
      via: c.var.auth.via,
      createdAt: now,
    }),
    db
      .update(promptsTable)
      .set({ currentVersion: version })
      .where(and(eq(promptsTable.id, prompt.id), eq(promptsTable.teamId, team.id))),
    removeFromSearch(db, prompt.id),
    addToSearch(db, {
      kind: "prompt",
      refId: prompt.id,
      teamId: team.id,
      projectId: null,
      text: promptSearchText({ title: prompt.title, tag: prompt.tag, body: oldBody }),
    }),
    touchTeam(db, team.id, now),
    audit(db, c.var.auth, "prompt.restored", prompt.id, now, { version, from: body.version }),
  ]);
  return c.json({ version });
});

prompts.post("/:id/archive", requirePromptEditor, async (c) => {
  const { team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const prompt = await findPrompt(db, team.id, c.req.param("id"));
  await db.batch([
    db
      .update(promptsTable)
      .set({ archivedAt: now })
      .where(and(eq(promptsTable.id, prompt.id), eq(promptsTable.teamId, team.id))),
    removeFromSearch(db, prompt.id),
    touchTeam(db, team.id, now),
  ]);
  return c.json({ ok: true });
});

// Everyone can fill in a prompt, so remembered answers need no edit permission. They belong to one person, and nothing
// else on the team changes when they're saved, so these don't touch `changed_at`.

prompts.put("/:id/answers", async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, saveAnswersRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const prompt = await findPrompt(db, team.id, c.req.param("id"));
  await db
    .insert(promptAnswers)
    .values({
      teamId: team.id,
      memberId: member.id,
      promptId: prompt.id,
      values: body.values,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [promptAnswers.memberId, promptAnswers.promptId],
      set: { values: body.values, updatedAt: now },
    });
  return c.json({ ok: true });
});

prompts.delete("/:id/answers", async (c) => {
  const { member, team } = c.var.auth;
  const db = getDb(c.env);
  const prompt = await findPrompt(db, team.id, c.req.param("id"));
  await db
    .delete(promptAnswers)
    .where(
      and(
        eq(promptAnswers.memberId, member.id),
        eq(promptAnswers.promptId, prompt.id),
        eq(promptAnswers.teamId, team.id),
      ),
    );
  return c.json({ ok: true });
});
