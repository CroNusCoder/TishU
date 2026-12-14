import {
  idSchema,
  type ListTemplatesResponse,
  nextWeeklyAt,
  saveTemplateRequestSchema,
  type Template,
  useTemplateRequestSchema,
} from "@tishu/shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { ulid } from "ulid";
import { canAssignOthers } from "../auth/permissions";
import { requireManager } from "../auth/require";
import { type Db, getDb } from "../db/client";
import {
  members,
  projects,
  prompts,
  teams,
  type TemplateStep,
  templates as templatesTable,
} from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import { runtimeFor } from "../notify";
import { createTasksFrom, DEFAULT_DUE_TIME } from "../templates";
import type { AppEnv } from "../types";

type Body = z.output<typeof saveTemplateRequestSchema>;

/** Everyone and everything a template names must be on this team. */
async function checkReferences(db: Db, teamId: string, body: Body) {
  const assignees = body.steps.flatMap((s) => (s.defaultAssigneeId ? [s.defaultAssigneeId] : []));
  const promptIds = body.steps.flatMap((s) => (s.promptId ? [s.promptId] : []));
  const [foundMembers, foundPrompts, foundProjects] = await Promise.all([
    assignees.length === 0
      ? []
      : db
          .select({ id: members.id })
          .from(members)
          .where(and(eq(members.teamId, teamId), inArray(members.id, assignees))),
    promptIds.length === 0
      ? []
      : db
          .select({ id: prompts.id })
          .from(prompts)
          .where(and(eq(prompts.teamId, teamId), inArray(prompts.id, promptIds))),
    body.repeat
      ? db
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.teamId, teamId),
              eq(projects.id, body.repeat.projectId),
              isNull(projects.archivedAt),
            ),
          )
      : [],
  ]);
  if (
    new Set(assignees).size !== foundMembers.length ||
    new Set(promptIds).size !== foundPrompts.length ||
    (body.repeat && foundProjects.length === 0)
  ) {
    throw apiError(400, "bad_request");
  }
}

function rowFields(body: Body, now: number) {
  const steps: TemplateStep[] = body.steps.map((step) => ({
    dayOffset: step.dayOffset,
    title: step.title,
    ...(step.defaultAssigneeId ? { defaultAssigneeId: step.defaultAssigneeId } : {}),
    ...(step.promptId ? { promptId: step.promptId } : {}),
  }));
  const repeat = body.repeat ?? null;
  return {
    title: body.title,
    steps,
    repeatRule: repeat && { weekday: repeat.weekday, time: repeat.time },
    projectId: repeat?.projectId ?? null,
    nextRunAt: repeat ? nextWeeklyAt(now, repeat.weekday, repeat.time) : null,
  };
}

async function findTemplate(db: Db, teamId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [template] = await db
    .select()
    .from(templatesTable)
    .where(
      and(
        eq(templatesTable.id, id.data),
        eq(templatesTable.teamId, teamId),
        isNull(templatesTable.archivedAt),
      ),
    );
  if (!template) throw apiError(404, "not_found");
  return template;
}

export const templates = new Hono<AppEnv>();

templates.get("/", async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const db = getDb(c.env);
  const allowed = await allowedProjectIds();
  const [rows, people, promptRows, projectRows] = await Promise.all([
    db
      .select()
      .from(templatesTable)
      .where(and(eq(templatesTable.teamId, team.id), isNull(templatesTable.archivedAt)))
      .orderBy(asc(templatesTable.title), asc(templatesTable.id)),
    db
      .select({ id: members.id, name: members.name })
      .from(members)
      .where(eq(members.teamId, team.id)),
    db
      .select({ id: prompts.id, title: prompts.title })
      .from(prompts)
      .where(eq(prompts.teamId, team.id)),
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.teamId, team.id)),
  ]);

  const list: Template[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    steps: row.steps.map((step) => ({
      dayOffset: step.dayOffset,
      title: step.title,
      defaultAssigneeId: step.defaultAssigneeId ?? null,
      assigneeName: people.find((p) => p.id === step.defaultAssigneeId)?.name ?? null,
      promptId: step.promptId ?? null,
      promptTitle: promptRows.find((p) => p.id === step.promptId)?.title ?? null,
    })),
    repeat:
      row.repeatRule && row.projectId
        ? {
            ...row.repeatRule,
            projectId: allowed.includes(row.projectId) ? row.projectId : null,
            projectName: allowed.includes(row.projectId)
              ? (projectRows.find((p) => p.id === row.projectId)?.name ?? null)
              : null,
          }
        : null,
    nextRunAt: row.nextRunAt,
  }));
  return c.json<ListTemplatesResponse>({ templates: list });
});

templates.post("/", requireManager, async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, saveTemplateRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  await checkReferences(db, team.id, body);

  const id = ulid(now);
  await db.batch([
    db.insert(templatesTable).values({
      id,
      teamId: team.id,
      createdBy: member.id,
      createdAt: now,
      ...rowFields(body, now),
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ id }, 201);
});

templates.put("/:id", requireManager, async (c) => {
  const { team } = c.var.auth;
  const body = await parseJson(c, saveTemplateRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const template = await findTemplate(db, team.id, c.req.param("id"));
  await checkReferences(db, team.id, body);

  await db.batch([
    db
      .update(templatesTable)
      .set(rowFields(body, now))
      .where(and(eq(templatesTable.id, template.id), eq(templatesTable.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ id: template.id });
});

templates.post("/:id/archive", requireManager, async (c) => {
  const { team } = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const template = await findTemplate(db, team.id, c.req.param("id"));
  await db.batch([
    db
      .update(templatesTable)
      .set({ archivedAt: now, nextRunAt: null })
      .where(and(eq(templatesTable.id, template.id), eq(templatesTable.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ ok: true });
});

templates.post("/:id/use", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, useTemplateRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  // A template hands tasks to other people, which is the "Create tasks for others" row of the Who can table.
  if (!canAssignOthers(auth)) throw apiError(403, "forbidden");
  const template = await findTemplate(db, auth.team.id, c.req.param("id"));
  if (!(await auth.allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");

  const result = await createTasksFrom(
    runtimeFor(c),
    template,
    {
      projectId: body.projectId,
      startDay: body.startDay,
      time: DEFAULT_DUE_TIME,
      createdBy: auth.member.id,
      actor: { id: auth.member.id, name: auth.member.name },
    },
    now,
  );
  return c.json(result, 201);
});
