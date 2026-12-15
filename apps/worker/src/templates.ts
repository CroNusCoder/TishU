import { addDays, awayOn, awayUntil, nextWeeklyIn, zonedDateTime, zonedDay } from "@tishu/shared";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "./auth/access";
import { insertTaskSkills, loadSkillNames } from "./lib/skills";
import type { Db } from "./db/client";
import {
  auditLog,
  checklistItems,
  guides,
  members,
  projects,
  prompts,
  promptVersions,
  reminders,
  taskGuides,
  tasks,
  teams,
  type TemplateStep,
  templates,
  unavailableDays,
} from "./db/schema";
import { notify, type Runtime } from "./notify";
import { nextTaskNumber } from "./lib/task-numbers";
import { remindersFor } from "./reminders";
import { addToSearch, taskSearchText } from "./search";

// Steps from "Use template" are due at the same time New task suggests.
export const DEFAULT_DUE_TIME = "21:00";

// A repeating template makes its tasks a day before they're due, so people have notice and the 3-hour reminder can fire.
const REPEAT_LEAD_MS = 24 * 60 * 60 * 1000;
const REPEATS_PER_RUN = 5;
// After an outage, a week's tasks that are this far past due aren't worth creating.
const TOO_LATE_MS = 24 * 60 * 60 * 1000;

async function currentPromptVersions(db: Db, teamId: string, steps: TemplateStep[]) {
  const ids = steps.flatMap((step) => (step.promptId ? [step.promptId] : []));
  if (ids.length === 0) return new Map<string, string>();
  const rows = await db
    .select({ promptId: prompts.id, versionId: promptVersions.id })
    .from(prompts)
    .innerJoin(
      promptVersions,
      and(
        eq(promptVersions.promptId, prompts.id),
        eq(promptVersions.version, prompts.currentVersion),
      ),
    )
    .where(and(eq(prompts.teamId, teamId), isNull(prompts.archivedAt), inArray(prompts.id, ids)));
  return new Map(rows.map((row) => [row.promptId, row.versionId]));
}

type Source = { id: string; teamId: string; title: string; steps: TemplateStep[] };

/** Guides a step may link: the team's own, or this project's, and not archived. */
async function usableGuides(db: Db, teamId: string, projectId: string, steps: TemplateStep[]) {
  const ids = [...new Set(steps.flatMap((step) => (step.guideId ? [step.guideId] : [])))];
  if (ids.length === 0) return new Set<string>();
  const rows = await db
    .select({ id: guides.id })
    .from(guides)
    .where(
      and(
        eq(guides.teamId, teamId),
        inArray(guides.id, ids),
        isNull(guides.archivedAt),
        or(isNull(guides.projectId), eq(guides.projectId, projectId)),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** Each person's away days from `fromDay` on (step 2.08), so their steps can move past them. */
async function awaySpans(db: Db, teamId: string, memberIds: string[], fromDay: string) {
  const spans = new Map<string, { fromDay: string; toDay: string }[]>();
  if (memberIds.length === 0) return spans;
  const rows = await db
    .select({
      memberId: unavailableDays.memberId,
      fromDay: unavailableDays.fromDay,
      toDay: unavailableDays.toDay,
    })
    .from(unavailableDays)
    .where(
      and(
        eq(unavailableDays.teamId, teamId),
        inArray(unavailableDays.memberId, memberIds),
        gte(unavailableDays.toDay, fromDay),
      ),
    );
  for (const row of rows) spans.set(row.memberId, [...(spans.get(row.memberId) ?? []), row]);
  return spans;
}

/** The first day on or after `day` that the person isn't away. */
export function firstDayBack(spans: readonly { fromDay: string; toDay: string }[], day: string) {
  let current = day;
  // Each turn jumps past a whole joined absence, so this ends.
  while (awayOn(spans, current)) {
    const until = awayUntil(spans, current);
    if (until === null) break;
    current = addDays(until, 1);
  }
  return current;
}

/**
 * Creates every task in a template at once, with their checklists, guides and reminders. A step's person keeps it only
 * if they can see this project; otherwise nobody has it yet, because they couldn't open it. A step whose person is away
 * on its day moves to the first day they're back.
 */
export async function createTasksFrom(
  runtime: Runtime,
  template: Source,
  {
    projectId,
    startDay,
    time,
    timeZone,
    personId = null,
    createdBy,
    actor,
  }: {
    projectId: string;
    startDay: string;
    time: string;
    timeZone: string;
    /** Who "the new person" is. */
    personId?: string | null;
    createdBy: string;
    /** Who asked. `via` is "claude" when they asked through the Claude connector (step 3.01). */
    actor: { id: string; name: string; via?: "claude" | null } | null;
  },
  now: number,
) {
  const { db } = runtime;
  const people = await loadPeopleWhoCanSee(db, template.teamId, projectId);
  const [versions, guideIds] = await Promise.all([
    currentPromptVersions(db, template.teamId, template.steps),
    usableGuides(db, template.teamId, projectId, template.steps),
  ]);

  const wantedBy = template.steps.map((step) =>
    step.forNewPerson ? personId : (step.defaultAssigneeId ?? null),
  );
  const assigneeOf = wantedBy.map((wanted) =>
    people.some((person) => person.id === wanted) ? wanted : null,
  );
  const away = await awaySpans(
    db,
    template.teamId,
    [...new Set(assigneeOf.flatMap((id) => (id ? [id] : [])))],
    startDay,
  );

  const rows = template.steps.map((step, index) => {
    const assigneeId = assigneeOf[index] ?? null;
    const planned = addDays(startDay, step.dayOffset);
    const day = assigneeId ? firstDayBack(away.get(assigneeId) ?? [], planned) : planned;
    return {
      id: ulid(now),
      teamId: template.teamId,
      projectId,
      title: step.title,
      details: step.description ?? null,
      assigneeId,
      createdBy,
      // Whoever the tasks are made for checks the work, as with a task made by hand.
      reviewerId: createdBy,
      dueAt: zonedDateTime(day, time, timeZone),
      promptVersionId: step.promptId ? (versions.get(step.promptId) ?? null) : null,
      via: actor?.via ?? null,
      createdAt: now,
      updatedAt: now,
    };
  });

  // Skills ride along to each task (step 2.10). Only ones still on the team's list.
  const liveSkills = await loadSkillNames(
    db,
    template.teamId,
    template.steps.flatMap((step) => step.skillIds ?? []),
  );

  await db.batch([
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, template.teamId)),
    // Each task takes the next number in turn (step 1.10).
    ...rows.flatMap((row) => {
      const numbering = nextTaskNumber(db, template.teamId);
      return [numbering.bump, db.insert(tasks).values({ ...row, number: numbering.number })];
    }),
    ...rows.flatMap((row, index) =>
      (template.steps[index]?.checklist ?? []).map((label, sort) =>
        db.insert(checklistItems).values({
          id: ulid(now),
          teamId: row.teamId,
          taskId: row.id,
          label,
          sort,
        }),
      ),
    ),
    ...rows.flatMap((row, index) => {
      const guideId = template.steps[index]?.guideId;
      return guideId && guideIds.has(guideId)
        ? [db.insert(taskGuides).values({ teamId: row.teamId, taskId: row.id, guideId })]
        : [];
    }),
    ...rows.flatMap((row, index) =>
      insertTaskSkills(
        db,
        row.teamId,
        row.id,
        (template.steps[index]?.skillIds ?? []).filter((id) => liveSkills.has(id)),
      ),
    ),
    ...rows.map((row) =>
      db.insert(auditLog).values({
        id: ulid(now),
        teamId: row.teamId,
        actorId: actor?.id ?? null,
        source: !actor ? "cron" : actor.via ? "connector" : "web",
        action: "task.created",
        targetKind: "task",
        targetId: row.id,
        detail: { template: template.id },
        at: now,
      }),
    ),
    ...rows.map((row) =>
      addToSearch(db, {
        kind: "task",
        refId: row.id,
        teamId: row.teamId,
        projectId: row.projectId,
        text: taskSearchText({ title: row.title, details: row.details }),
      }),
    ),
    ...rows.flatMap((row) =>
      remindersFor({ ...row, status: "todo", remindBefore: true, remindAtDeadline: true }, now).map(
        (reminder) => db.insert(reminders).values(reminder),
      ),
    ),
  ]);

  // One alert per person, not one per task.
  const assignees = new Map<string, typeof rows>();
  for (const row of rows) {
    if (row.assigneeId) {
      assignees.set(row.assigneeId, [...(assignees.get(row.assigneeId) ?? []), row]);
    }
  }
  for (const [memberId, theirs] of assignees) {
    const [first] = theirs;
    await notify(
      runtime,
      { teamId: template.teamId, actorId: actor?.id ?? null, memberIds: [memberId] },
      {
        kind: "assigned",
        title: actor?.name ?? template.title,
        body:
          theirs.length === 1
            ? `assigned you "${first?.title}"`
            : `assigned you ${theirs.length} tasks from "${template.title}"`,
        link: theirs.length === 1 ? `/tasks/${first?.id}` : "/tasks",
      },
      now,
    );
  }

  return {
    created: rows.length,
    taskIds: rows.map((row) => row.id),
    unassigned: rows.filter((row, index) => row.assigneeId === null && Boolean(wantedBy[index]))
      .length,
  };
}

/** The cron run's part: makes the tasks of any weekly template coming up. Returns how many people-sized jobs it did. */
export async function runRepeatingTemplates(runtime: Runtime, now: number, limit: number) {
  const { db } = runtime;
  if (limit <= 0) return 0;

  const due = await db
    .select({ template: templates, timeZone: teams.timezone })
    .from(templates)
    .innerJoin(teams, eq(templates.teamId, teams.id))
    .where(
      and(
        isNull(templates.archivedAt),
        // Step 5.07: a suspended team gets no new tasks; its repeats pick up again once it is restored.
        isNull(teams.suspendedAt),
        isNotNull(templates.nextRunAt),
        lte(templates.nextRunAt, now + REPEAT_LEAD_MS),
      ),
    )
    .orderBy(asc(templates.nextRunAt))
    .limit(Math.min(limit, REPEATS_PER_RUN));

  let used = 0;
  for (const { template, timeZone } of due) {
    // Whatever's left stays due, and the next run picks it up.
    if (used >= limit) break;
    const { nextRunAt: occurrence, repeatRule: repeat, projectId } = template;
    if (occurrence === null || !repeat || !projectId) continue;

    // Moved on first, in one statement, so two runs at once can't both make this week's tasks.
    const after = Math.max(occurrence, now);
    const moved = await db
      .update(templates)
      .set({ nextRunAt: nextWeeklyIn(after, repeat.weekday, repeat.time, timeZone) })
      .where(and(eq(templates.id, template.id), eq(templates.nextRunAt, occurrence)))
      .returning({ id: templates.id });
    if (moved.length === 0 || occurrence < now - TOO_LATE_MS) continue;

    const createdBy = template.createdBy ?? (await anyAdmin(db, template.teamId));
    if (!createdBy) continue;
    await createTasksFrom(
      runtime,
      template,
      {
        projectId,
        startDay: zonedDay(occurrence, timeZone),
        time: repeat.time,
        timeZone,
        createdBy,
        actor: null,
      },
      now,
    );
    used += template.steps.length;
  }
  return used;
}

/**
 * Step 2.09: makes a new member's playbook tasks, dated from the day they first sign in. `playbook_id` is cleared in the
 * same statement that claims it, so two sign-ins at once, or a second sign-in later, make nothing more. If making the
 * tasks fails, the claim is put back and the next sign-in tries again.
 */
export async function startPlaybook(
  runtime: Runtime,
  member: { id: string; teamId: string; playbookId: string | null },
  now: number,
) {
  const { db } = runtime;
  const { playbookId } = member;
  if (!playbookId) return null;
  const claimed = await db
    .update(members)
    .set({ playbookId: null })
    .where(and(eq(members.id, member.id), eq(members.playbookId, playbookId)))
    .returning({ id: members.id });
  if (claimed.length === 0) return null;

  const [found] = await db
    .select({ template: templates, timeZone: teams.timezone })
    .from(templates)
    .innerJoin(teams, eq(templates.teamId, teams.id))
    .innerJoin(projects, eq(templates.projectId, projects.id))
    .where(
      and(
        eq(templates.id, playbookId),
        eq(templates.teamId, member.teamId),
        isNull(templates.archivedAt),
        isNotNull(templates.playbookRole),
        isNull(projects.archivedAt),
      ),
    );
  // Archived since they were added, or no longer a playbook: nothing to make.
  if (!found?.template.projectId) return null;
  const { template, timeZone } = found;
  const createdBy = template.createdBy ?? (await anyAdmin(db, template.teamId));
  if (!createdBy) return null;

  try {
    return await createTasksFrom(
      runtime,
      template,
      {
        projectId: found.template.projectId,
        startDay: zonedDay(now, timeZone),
        time: DEFAULT_DUE_TIME,
        timeZone,
        personId: member.id,
        createdBy,
        actor: null,
      },
      now,
    );
  } catch (error) {
    await db
      .update(members)
      .set({ playbookId })
      .where(and(eq(members.id, member.id), isNull(members.playbookId)));
    throw error;
  }
}

async function anyAdmin(db: Db, teamId: string) {
  const [admin] = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(
        eq(members.teamId, teamId),
        inArray(members.role, ["owner", "admin"]),
        inArray(members.status, ["invited", "active"]),
      ),
    )
    .limit(1);
  return admin?.id ?? null;
}
