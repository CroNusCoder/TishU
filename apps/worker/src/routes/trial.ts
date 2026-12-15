import {
  submitTrialRequestSchema,
  type Trial,
  type TrialResponse,
  type TrialRound,
} from "@tishu/shared";
import { and, asc, count, eq, inArray, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { clearTrialCookie, endTrialPass, readTrialPass } from "../auth/trial-pass";
import { type Db, getDb } from "../db/client";
import {
  auditLog,
  checklistItems,
  guides,
  taskGuides,
  tasks,
  teams,
  trialSubmissions,
} from "../db/schema";
import { apiError, isUniqueViolation, parseJson } from "../lib/http";
import { notify, runtimeFor } from "../notify";
import { trialsFor } from "./hiring";
import type { AppEnv } from "../types";

/**
 * `/api/trial` (step 5.12): everything an applicant on trial can reach. Read with the trial pass only: never a session,
 * never another team's data. Each application shows exactly one task, its checklist and its guide, and their own
 * hand-ins with the answers to them.
 */
export const trial = new Hono<AppEnv>();

const SUBMITTABLE = ["todo", "doing", "changes_requested"];

async function passOrFail(c: Parameters<typeof readTrialPass>[0], db: Db, now: number) {
  const pass = await readTrialPass(c, db, now);
  if (!pass) throw apiError(401, "no_trial_pass");
  return pass;
}

async function loadTrial(
  db: Db,
  row: Awaited<ReturnType<typeof trialsFor>>[number],
): Promise<Trial | null> {
  const { applicant, opening, teamName } = row;
  if (!applicant.trialTaskId) return null;
  const [[task], checklist, guideRows, rounds] = await db.batch([
    db
      .select({
        title: tasks.title,
        details: tasks.details,
        doneExampleMd: tasks.doneExampleMd,
        dueAt: tasks.dueAt,
        status: tasks.status,
      })
      .from(tasks)
      .where(
        and(
          eq(tasks.id, applicant.trialTaskId),
          eq(tasks.teamId, applicant.teamId),
          isNull(tasks.archivedAt),
        ),
      ),
    db
      .select({ label: checklistItems.label })
      .from(checklistItems)
      .where(
        and(
          eq(checklistItems.taskId, applicant.trialTaskId),
          eq(checklistItems.teamId, applicant.teamId),
        ),
      )
      .orderBy(asc(checklistItems.sort)),
    db
      .select({ title: guides.title, bodyMd: guides.bodyMd })
      .from(taskGuides)
      .innerJoin(guides, eq(guides.id, taskGuides.guideId))
      .where(
        and(
          eq(taskGuides.taskId, applicant.trialTaskId),
          eq(taskGuides.teamId, applicant.teamId),
          eq(guides.teamId, applicant.teamId),
          isNull(guides.archivedAt),
        ),
      ),
    db
      .select()
      .from(trialSubmissions)
      .where(
        and(
          eq(trialSubmissions.applicantId, applicant.id),
          eq(trialSubmissions.teamId, applicant.teamId),
        ),
      )
      .orderBy(asc(trialSubmissions.round)),
  ]);
  if (!task) return null;
  return {
    applicantId: applicant.id,
    teamName,
    openingTitle: opening.title,
    task: { ...task, checklist: checklist.map((item) => item.label) },
    guides: guideRows,
    rounds: rounds.map((round): TrialRound => ({
      round: round.round,
      note: round.noteMd,
      links: Array.isArray(round.links) ? round.links : [],
      createdAt: round.createdAt,
      decision: round.decision,
      reviewNote: round.reviewNoteMd,
    })),
    canSubmit: SUBMITTABLE.includes(task.status),
  };
}

trial.get("/", async (c) => {
  const db = getDb(c.env);
  const pass = await passOrFail(c, db, Date.now());
  const rows = await trialsFor(db, pass.email);
  const trials = (await Promise.all(rows.map((row) => loadTrial(db, row)))).filter(
    (t): t is Trial => t !== null,
  );
  return c.json<TrialResponse>({ name: pass.name, trials });
});

trial.post("/:applicantId/submit", async (c) => {
  const db = getDb(c.env);
  const now = Date.now();
  const pass = await passOrFail(c, db, now);
  const body = await parseJson(c, submitTrialRequestSchema);
  // Only an application under this pass's own address: anyone else's id is the same 404 as one that doesn't exist.
  const row = (await trialsFor(db, pass.email)).find(
    (r) => r.applicant.id === c.req.param("applicantId"),
  );
  const taskId = row?.applicant.trialTaskId;
  if (!row || !taskId) throw apiError(404, "not_found");
  const { applicant } = row;
  const [task] = await db
    .select({
      id: tasks.id,
      projectId: tasks.projectId,
      title: tasks.title,
      status: tasks.status,
      reviewerId: tasks.reviewerId,
    })
    .from(tasks)
    .where(and(eq(tasks.id, taskId), eq(tasks.teamId, applicant.teamId), isNull(tasks.archivedAt)));
  if (!task) throw apiError(404, "not_found");
  if (!SUBMITTABLE.includes(task.status)) throw apiError(409, "status_not_allowed");
  const [rounds] = await db
    .select({ n: count() })
    .from(trialSubmissions)
    .where(eq(trialSubmissions.applicantId, applicant.id));
  const round = (rounds?.n ?? 0) + 1;

  await db
    .batch([
      // Goes first: a second hand-in racing this one for the same round fails here, before the task changes.
      db.insert(trialSubmissions).values({
        id: ulid(now),
        teamId: applicant.teamId,
        applicantId: applicant.id,
        taskId: task.id,
        noteMd: body.note,
        links: body.links,
        round,
        createdAt: now,
      }),
      db
        .update(tasks)
        .set({ status: "submitted", doneAt: null, updatedAt: now })
        .where(
          and(
            eq(tasks.id, task.id),
            eq(tasks.teamId, applicant.teamId),
            inArray(tasks.status, ["todo", "doing", "changes_requested"]),
          ),
        ),
      db.update(teams).set({ changedAt: now }).where(eq(teams.id, applicant.teamId)),
      db.insert(auditLog).values({
        id: ulid(now),
        teamId: applicant.teamId,
        actorId: null,
        action: "task.submitted",
        targetKind: "task",
        targetId: task.id,
        detail: { round, trial: true, links: body.links.length },
        at: now,
      }),
    ])
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) throw apiError(409, "edited_elsewhere");
      throw error;
    });

  if (task.reviewerId) {
    await notify(
      runtimeFor(c),
      { teamId: applicant.teamId, actorId: null, memberIds: [task.reviewerId] },
      {
        kind: "submitted",
        title: applicant.name,
        body: `handed in the trial task "${task.title}" for review`,
        link: `/tasks/${task.id}`,
      },
      now,
    );
  }
  return c.json({ round });
});

trial.post("/signout", async (c) => {
  const db = getDb(c.env);
  const pass = await readTrialPass(c, db, Date.now());
  if (pass) await endTrialPass(db, pass.passId);
  clearTrialCookie(c);
  return c.json({ ok: true });
});
