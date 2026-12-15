import {
  idSchema,
  type ListTemplatesResponse,
  nextWeeklyIn,
  saveTemplateRequestSchema,
  type Template,
  useTemplateRequestSchema,
} from "@tishu/shared";
import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { ulid } from "ulid";
import { ensure, requireCan } from "../auth/permissions";
import type { AuthContext } from "../types";
import { type Db, getDb } from "../db/client";
import {
  guides,
  members,
  projects,
  prompts,
  teams,
  type TemplateStep,
  templates as templatesTable,
} from "../db/schema";
import { apiError, parseJson } from "../lib/http";
import { runtimeFor } from "../notify";
import { loadSkillNames, resolveSkillRefGroups } from "../lib/skills";
import { createTasksFrom, DEFAULT_DUE_TIME } from "../templates";
import type { AppEnv } from "../types";

type Body = z.output<typeof saveTemplateRequestSchema>;

/** The one project a repeat or a playbook puts its tasks in. */
const targetProject = (body: Body) => body.repeat?.projectId ?? body.playbook?.projectId ?? null;

/**
 * Everyone and everything a template names must be on this team, and its project one the writer can see: a lead can't
 * point a repeat at a project hidden from them.
 */
async function checkReferences(db: Db, auth: AuthContext, body: Body) {
  const teamId = auth.team.id;
  const assignees = body.steps.flatMap((s) => (s.defaultAssigneeId ? [s.defaultAssigneeId] : []));
  const promptIds = body.steps.flatMap((s) => (s.promptId ? [s.promptId] : []));
  const guideIds = body.steps.flatMap((s) => (s.guideId ? [s.guideId] : []));
  const projectId = targetProject(body);
  const [foundMembers, foundPrompts, foundGuides, foundProjects, allowed] = await Promise.all([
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
    guideIds.length === 0
      ? []
      : db
          .select({ id: guides.id, projectId: guides.projectId })
          .from(guides)
          .where(
            and(eq(guides.teamId, teamId), inArray(guides.id, guideIds), isNull(guides.archivedAt)),
          ),
    projectId
      ? db
          .select({ id: projects.id })
          .from(projects)
          .where(
            and(
              eq(projects.teamId, teamId),
              eq(projects.id, projectId),
              isNull(projects.archivedAt),
            ),
          )
      : [],
    projectId ? auth.allowedProjectIds() : Promise.resolve<string[]>([]),
  ]);
  if (
    new Set(assignees).size !== foundMembers.length ||
    new Set(promptIds).size !== foundPrompts.length ||
    new Set(guideIds).size !== foundGuides.length ||
    (projectId && (foundProjects.length === 0 || !allowed.includes(projectId)))
  ) {
    throw apiError(400, "bad_request");
  }
  // A project's own guide only makes sense on that project's tasks; a team guide fits anywhere.
  if (projectId && foundGuides.some((guide) => guide.projectId && guide.projectId !== projectId)) {
    throw apiError(400, "bad_request");
  }
}

function rowFields(body: Body, skillIds: string[][], now: number, timeZone: string) {
  const steps: TemplateStep[] = body.steps.map((step, index) => ({
    dayOffset: step.dayOffset,
    title: step.title,
    ...(step.description ? { description: step.description } : {}),
    ...(step.checklist.length > 0 ? { checklist: step.checklist } : {}),
    ...(step.defaultAssigneeId ? { defaultAssigneeId: step.defaultAssigneeId } : {}),
    ...(step.forNewPerson ? { forNewPerson: true as const } : {}),
    ...(step.guideId ? { guideId: step.guideId } : {}),
    ...(step.promptId ? { promptId: step.promptId } : {}),
    ...(skillIds[index]?.length ? { skillIds: skillIds[index] } : {}),
  }));
  const repeat = body.repeat ?? null;
  return {
    title: body.title,
    steps,
    repeatRule: repeat && { weekday: repeat.weekday, time: repeat.time },
    projectId: targetProject(body),
    playbookRole: body.playbook?.role ?? null,
    nextRunAt: repeat ? nextWeeklyIn(now, repeat.weekday, repeat.time, timeZone) : null,
  };
}

/** The skills on each step, as ids; typed names are added to the team's list (step 2.10). */
const stepSkills = (db: Db, auth: AuthContext, body: Body, now: number) =>
  resolveSkillRefGroups(
    db,
    { teamId: auth.team.id, memberId: auth.member.id },
    body.steps.map((step) => step.skills),
    now,
  );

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
  const [rows, people, promptRows, guideRows, projectRows] = await Promise.all([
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
      .select({ id: guides.id, title: guides.title, projectId: guides.projectId })
      .from(guides)
      .where(and(eq(guides.teamId, team.id), isNull(guides.archivedAt))),
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.teamId, team.id)),
  ]);

  const skillNames = await loadSkillNames(
    db,
    team.id,
    rows.flatMap((row) => row.steps.flatMap((step) => step.skillIds ?? [])),
  );
  // A guide that lives in a project they can't see shows as no guide, as it would on the task.
  const visibleGuide = (id: string | undefined) =>
    guideRows.find(
      (guide) => guide.id === id && (guide.projectId === null || allowed.includes(guide.projectId)),
    );
  const projectFor = (projectId: string) =>
    allowed.includes(projectId)
      ? { projectId, projectName: projectRows.find((p) => p.id === projectId)?.name ?? null }
      : { projectId: null, projectName: null };

  const list: Template[] = rows.map((row) => ({
    id: row.id,
    title: row.title,
    steps: row.steps.map((step) => ({
      dayOffset: step.dayOffset,
      title: step.title,
      description: step.description ?? null,
      checklist: step.checklist ?? [],
      defaultAssigneeId: step.defaultAssigneeId ?? null,
      assigneeName: people.find((p) => p.id === step.defaultAssigneeId)?.name ?? null,
      forNewPerson: step.forNewPerson === true,
      guideId: visibleGuide(step.guideId)?.id ?? null,
      guideTitle: visibleGuide(step.guideId)?.title ?? null,
      // A skill removed from the list since drops off quietly.
      skills: (step.skillIds ?? []).flatMap((skillId) => {
        const name = skillNames.get(skillId);
        return name ? [{ id: skillId, name }] : [];
      }),
      promptId: step.promptId ?? null,
      promptTitle: promptRows.find((p) => p.id === step.promptId)?.title ?? null,
    })),
    repeat:
      row.repeatRule && row.projectId ? { ...row.repeatRule, ...projectFor(row.projectId) } : null,
    playbook:
      row.playbookRole && row.projectId
        ? { role: row.playbookRole, ...projectFor(row.projectId) }
        : null,
    nextRunAt: row.nextRunAt,
  }));
  return c.json<ListTemplatesResponse>({ templates: list });
});

templates.post("/", requireCan("manage_templates"), async (c) => {
  const { member, team } = c.var.auth;
  const body = await parseJson(c, saveTemplateRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  await checkReferences(db, c.var.auth, body);
  const skillIds = await stepSkills(db, c.var.auth, body, now);

  const id = ulid(now);
  await db.batch([
    db.insert(templatesTable).values({
      id,
      teamId: team.id,
      createdBy: member.id,
      createdAt: now,
      ...rowFields(body, skillIds, now, team.timezone),
    }),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ id }, 201);
});

templates.put("/:id", requireCan("manage_templates"), async (c) => {
  const { team } = c.var.auth;
  const body = await parseJson(c, saveTemplateRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const template = await findTemplate(db, team.id, c.req.param("id"));
  await checkReferences(db, c.var.auth, body);
  const skillIds = await stepSkills(db, c.var.auth, body, now);

  await db.batch([
    db
      .update(templatesTable)
      .set(rowFields(body, skillIds, now, team.timezone))
      .where(and(eq(templatesTable.id, template.id), eq(templatesTable.teamId, team.id))),
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, team.id)),
  ]);
  return c.json({ id: template.id });
});

templates.post("/:id/archive", requireCan("manage_templates"), async (c) => {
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
  const template = await findTemplate(db, auth.team.id, c.req.param("id"));
  if (!(await auth.allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");
  // A template hands tasks to other people: creating tasks for others in that project.
  await ensure(auth, "create_task", { projectId: body.projectId, assigneeId: null });
  if (body.personId) {
    const [person] = await db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.id, body.personId),
          eq(members.teamId, auth.team.id),
          or(eq(members.status, "invited"), eq(members.status, "active")),
        ),
      );
    if (!person) throw apiError(404, "not_found");
  }

  const result = await createTasksFrom(
    runtimeFor(c),
    template,
    {
      projectId: body.projectId,
      startDay: body.startDay,
      time: DEFAULT_DUE_TIME,
      timeZone: auth.team.timezone,
      personId: body.personId ?? null,
      createdBy: auth.member.id,
      actor: { id: auth.member.id, name: auth.member.name, via: auth.via },
    },
    now,
  );
  return c.json({ created: result.created, unassigned: result.unassigned }, 201);
});
