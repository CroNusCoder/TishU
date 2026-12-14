import { addIstDays, istDateTime, istDay, nextWeeklyAt } from "@tishu/shared";
import { and, asc, eq, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "./auth/access";
import type { Db } from "./db/client";
import {
  auditLog,
  members,
  prompts,
  promptVersions,
  reminders,
  tasks,
  teams,
  type TemplateStep,
  templates,
} from "./db/schema";
import { notify, type Runtime } from "./notify";
import { nextTaskNumber } from "./lib/task-numbers";
import { remindersFor } from "./reminders";
import { addToSearch } from "./search";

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

/**
 * Creates every task in a template at once, with their reminders. A step's usual person keeps it only if they can see this project;
 * otherwise nobody has it yet, because they couldn't open it.
 */
export async function createTasksFrom(
  runtime: Runtime,
  template: Source,
  {
    projectId,
    startDay,
    time,
    createdBy,
    actor,
  }: {
    projectId: string;
    startDay: string;
    time: string;
    createdBy: string;
    actor: { id: string; name: string } | null;
  },
  now: number,
) {
  const { db } = runtime;
  const people = await loadPeopleWhoCanSee(db, template.teamId, projectId);
  const versions = await currentPromptVersions(db, template.teamId, template.steps);

  const rows = template.steps.map((step) => {
    const wanted = step.defaultAssigneeId ?? null;
    const assigneeId = people.some((person) => person.id === wanted) ? wanted : null;
    return {
      id: ulid(now),
      teamId: template.teamId,
      projectId,
      title: step.title,
      assigneeId,
      createdBy,
      // Whoever the tasks are made for checks the work, as with a task made by hand.
      reviewerId: createdBy,
      dueAt: istDateTime(addIstDays(startDay, step.dayOffset), time),
      promptVersionId: step.promptId ? (versions.get(step.promptId) ?? null) : null,
      createdAt: now,
      updatedAt: now,
    };
  });

  await db.batch([
    db.update(teams).set({ changedAt: now }).where(eq(teams.id, template.teamId)),
    // Each task takes the next number in turn (step 1.10).
    ...rows.flatMap((row) => {
      const numbering = nextTaskNumber(db, template.teamId);
      return [numbering.bump, db.insert(tasks).values({ ...row, number: numbering.number })];
    }),
    ...rows.map((row) =>
      db.insert(auditLog).values({
        id: ulid(now),
        teamId: row.teamId,
        actorId: actor?.id ?? null,
        source: actor ? "web" : "cron",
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
        text: row.title,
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
    unassigned: rows.filter((row, index) => {
      const step = template.steps[index];
      return row.assigneeId === null && Boolean(step?.defaultAssigneeId);
    }).length,
  };
}

/** The cron run's part: makes the tasks of any weekly template coming up. Returns how many people-sized jobs it did. */
export async function runRepeatingTemplates(runtime: Runtime, now: number, limit: number) {
  const { db } = runtime;
  if (limit <= 0) return 0;

  const due = await db
    .select()
    .from(templates)
    .where(
      and(
        isNull(templates.archivedAt),
        isNotNull(templates.nextRunAt),
        lte(templates.nextRunAt, now + REPEAT_LEAD_MS),
      ),
    )
    .orderBy(asc(templates.nextRunAt))
    .limit(Math.min(limit, REPEATS_PER_RUN));

  let used = 0;
  for (const template of due) {
    // Whatever's left stays due, and the next run picks it up.
    if (used >= limit) break;
    const { nextRunAt: occurrence, repeatRule: repeat, projectId } = template;
    if (occurrence === null || !repeat || !projectId) continue;

    // Moved on first, in one statement, so two runs at once can't both make this week's tasks.
    const after = Math.max(occurrence, now);
    const moved = await db
      .update(templates)
      .set({ nextRunAt: nextWeeklyAt(after, repeat.weekday, repeat.time) })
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
        startDay: istDay(occurrence),
        time: repeat.time,
        createdBy,
        actor: null,
      },
      now,
    );
    used += template.steps.length;
  }
  return used;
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
