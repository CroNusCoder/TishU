import {
  addChecklistItemRequestSchema,
  can,
  canMoveStatus,
  reviewTaskRequestSchema,
  type ReviewTaskRequest,
  submitTaskRequestSchema,
  type SubmitTaskResponse,
  createCommentRequestSchema,
  createTaskRequestSchema,
  findMentionIds,
  formatZonedDateTime,
  idSchema,
  DONE_PAGE_SIZE,
  type ListTasksResponse,
  listTasksQuerySchema,
  RECENT_DONE_DAYS,
  type TaskSummary,
  type TaskDetail,
  taskKey,
  taskKeySchema,
  updateChecklistItemRequestSchema,
  setTaskGuidesRequestSchema,
  setTaskSkillsRequestSchema,
  updateTaskRequestSchema,
} from "@tishu/shared";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { Hono } from "hono";
import { ulid } from "ulid";
import { inIds, loadPeopleWhoCanSee } from "../auth/access";
import { actorFor, ensure } from "../auth/permissions";
import { type Db, getDb } from "../db/client";
import {
  attachments,
  auditLog,
  captures,
  checklistItems,
  comments,
  members,
  mentions,
  prompts,
  reminders,
  promptVersions,
  reviews,
  submissions,
  taskGuides,
  tasks as tasksTable,
  teams,
} from "../db/schema";
import { apiError, describeError, isUniqueViolation, parseJson, parseQuery } from "../lib/http";
import { checkPickedGuides, replacePickedGuides, resolveTaskGuides } from "../lib/guides";
import {
  insertTaskSkills,
  loadTaskSkills,
  replaceTaskSkills,
  resolveSkillRefs,
} from "../lib/skills";
import { loadTaskReview, mayReview, maySubmit, moverFor } from "../lib/review";
import { reviewTrial, trialApplicantOf } from "../lib/trial-review";
import { nextTaskNumber } from "../lib/task-numbers";
import { isOpen } from "../lib/open-tasks";
import {
  selectTaskRows,
  selectTaskSummaries,
  summarizeTasks,
  TASK_ORDER,
} from "../lib/task-summaries";
import { type Notice, notify, type Runtime, runtimeFor, snippet } from "../notify";
import { clearReminders, remindersFor, rewriteReminders } from "../reminders";
import {
  addToSearch,
  moveTaskChildren,
  moveTaskDecisions,
  removeFromSearch,
  removeTaskChildren,
  taskSearchText,
} from "../search";
import { auditSource, type AppEnv, type AuthContext } from "../types";
import { findOwnCapture, ownCaptureFiles } from "./captures";
import { loadSubtreeIds } from "./projects";
import { log } from "../lib/log";

const MAX_COMMENTS = 500;

/** The task, only if this member may see it. "Doesn't exist" and "not yours" are the same 404, so ids can't be probed. */
export async function findVisibleTask(db: Db, auth: AuthContext, rawId: string) {
  const [task] = await db
    .select()
    .from(tasksTable)
    .where(
      and(
        taskIdentity(auth, rawId),
        eq(tasksTable.teamId, auth.team.id),
        isNull(tasksTable.archivedAt),
      ),
    );
  if (!task || !(await auth.allowedProjectIds()).includes(task.projectId)) {
    throw apiError(404, "not_found");
  }
  return task;
}

/**
 * A task by its id, or by its key such as KOV-42 when the prefix is this team's. Anything else is the same 404 as a task
 * that doesn't exist.
 */
function taskIdentity(auth: AuthContext, raw: string) {
  // Checked first: ids allow dashes too, but no id looks like a key (ids are 26-character ULIDs).
  const key = taskKeySchema.safeParse(raw);
  if (key.success) {
    if (key.data.prefix !== (auth.team.taskPrefix ?? "TSK")) throw apiError(404, "not_found");
    return eq(tasksTable.number, key.data.number);
  }
  const id = idSchema.safeParse(raw);
  if (id.success) return eq(tasksTable.id, id.data);
  throw apiError(404, "not_found");
}

type TaskAction =
  | "task.created"
  | "task.updated"
  | "task.archived"
  | "checklist.added"
  | "checklist.updated"
  | "checklist.removed"
  | "comment.added"
  | "task.guides_set"
  | "task.skills_set"
  | "task.submitted"
  | "task.reviewed";

/** One audit row for a change to a task or something on it. Goes in the same batch as the change. */
const audit = (
  db: Db,
  auth: AuthContext,
  action: TaskAction,
  taskId: string,
  at: number,
  detail?: Record<string, unknown>,
) =>
  db.insert(auditLog).values({
    id: ulid(at),
    teamId: auth.team.id,
    actorId: auth.member.id,
    source: auditSource(auth),
    action,
    targetKind: "task",
    targetId: taskId,
    detail,
    at,
  });

/** What `can("edit_task")` reads about a task, and which part of it changes. */
const taskResource = (
  task: { projectId: string; createdBy: string; assigneeId: string | null },
  part: "details" | "status" | "checklist",
) => ({ projectId: task.projectId, createdBy: task.createdBy, assigneeId: task.assigneeId, part });

/** Someone else can only be given a task in a project they can see, or they'd have a task they can't open. */
async function checkAssignee(db: Db, auth: AuthContext, assigneeId: string, projectId: string) {
  if (assigneeId === auth.member.id) return;
  const people = await loadPeopleWhoCanSee(db, auth.team.id, projectId);
  if (!people.some((person) => person.id === assigneeId)) throw apiError(400, "bad_request");
}

async function checkPromptVersion(db: Db, teamId: string, versionId: string) {
  const [version] = await db
    .select({ id: promptVersions.id })
    .from(promptVersions)
    .where(and(eq(promptVersions.id, versionId), eq(promptVersions.teamId, teamId)));
  if (!version) throw apiError(400, "bad_request");
}

/** Tells people about something on a task, as long as they can still see it. */
async function notifyAboutTask(
  runtime: Runtime,
  auth: AuthContext,
  task: { id: string; projectId: string },
  memberIds: (string | null)[],
  notice: Omit<Notice, "link">,
) {
  const recipients = memberIds.filter((id): id is string => id !== null && id !== auth.member.id);
  if (recipients.length === 0) return;
  // The change is already saved, so a failure here mustn't look like the change failed.
  try {
    const people = await loadPeopleWhoCanSee(runtime.db, auth.team.id, task.projectId);
    await notify(
      runtime,
      {
        teamId: auth.team.id,
        actorId: auth.member.id,
        memberIds: recipients.filter((id) => people.some((person) => person.id === id)),
      },
      { ...notice, title: auth.member.name, link: `/tasks/${task.id}` },
    );
  } catch (error) {
    log.error("Couldn't notify about a task", { cause: describeError(error as Error) });
  }
}

const touchTeam = (db: Db, teamId: string, now: number) =>
  db.update(teams).set({ changedAt: now }).where(eq(teams.id, teamId));

/** Names from the top of the tree down to this project, leaving out anything this member can't see. */
async function loadProjectPath(db: Db, auth: AuthContext, projectId: string) {
  const allowed = await auth.allowedProjectIds();
  const rows = await db.all<{ id: string; name: string }>(sql`
    WITH RECURSIVE above(id, name, parent_id, depth) AS (
      SELECT id, name, parent_id, 0 FROM projects WHERE id = ${projectId} AND team_id = ${auth.team.id}
      UNION ALL
      SELECT p.id, p.name, p.parent_id, a.depth + 1 FROM above a CROSS JOIN projects p ON p.id = a.parent_id
      WHERE p.team_id = ${auth.team.id}
    )
    SELECT id, name FROM above ORDER BY depth DESC`);
  return rows.filter((row) => allowed.includes(row.id)).map((row) => row.name);
}

export const tasks = new Hono<AppEnv>();

tasks.get("/", async (c) => {
  const auth = c.var.auth;
  const query = parseQuery(c, listTasksQuerySchema);
  const db = getDb(c.env);

  let projectIds = await auth.allowedProjectIds();
  if (query.projectId) {
    if (!projectIds.includes(query.projectId)) throw apiError(404, "not_found");
    const subtree = new Set(await loadSubtreeIds(db, auth.team.id, query.projectId));
    projectIds = projectIds.filter((id) => subtree.has(id));
  }

  const list = { teamId: auth.team.id, projectIds, prefix: auth.team.taskPrefix };
  const base = and(
    query.scope === "mine" ? eq(tasksTable.assigneeId, auth.member.id) : undefined,
    // Step 3.10: a saved view's skill. Matched inside this team only.
    query.skillId
      ? sql`EXISTS (SELECT 1 FROM task_skills ts WHERE ts.task_id = ${tasksTable.id} AND ts.team_id = ${auth.team.id} AND ts.skill_id = ${query.skillId})`
      : undefined,
  );

  // A range of deadlines (the calendar): every status, and the range keeps it short.
  if (query.dueFrom || query.dueBefore) {
    const rows = await selectTaskSummaries(db, {
      ...list,
      where: and(
        base,
        query.status ? eq(tasksTable.status, query.status) : undefined,
        query.dueFrom ? gte(tasksTable.dueAt, query.dueFrom) : undefined,
        query.dueBefore ? lt(tasksTable.dueAt, query.dueBefore) : undefined,
      ),
      orderBy: TASK_ORDER,
    });
    return c.json<ListTasksResponse>({
      tasks: rows,
      olderDoneBefore: null,
      olderDoneBeforeId: null,
    });
  }

  // Step 5.09: a page of older done tasks, newest first, for "Show older".
  if (query.doneBefore !== undefined) {
    if (query.status && query.status !== "done") {
      return c.json<ListTasksResponse>({
        tasks: [],
        olderDoneBefore: null,
        olderDoneBeforeId: null,
      });
    }
    const before = query.doneBefore;
    const after = query.doneBeforeId;
    const rows = await selectTaskSummaries(db, {
      ...list,
      where: and(
        base,
        eq(tasksTable.status, "done"),
        after === undefined
          ? lt(tasksTable.doneAt, before)
          : or(
              lt(tasksTable.doneAt, before),
              and(eq(tasksTable.doneAt, before), lt(tasksTable.id, after)),
            ),
      ),
      limit: DONE_PAGE_SIZE + 1,
      orderBy: [desc(tasksTable.doneAt), desc(tasksTable.id)],
    });
    const page = donePage(rows);
    return c.json<ListTasksResponse>(page);
  }

  // Step 5.09: the open tasks and the ones done lately, each read through an index on the status, so a year of
  // finished work isn't walked (docs/scale.md). Older done tasks come a page at a time.
  const since = Date.now() - RECENT_DONE_DAYS * 86_400_000;
  const wantsOpen = query.status !== "done";
  const wantsDone = !query.status || query.status === "done";
  const mineOnly = query.scope === "mine";
  const [openRows, doneRows, older] = await Promise.all([
    wantsOpen
      ? selectTaskRows(db, {
          ...list,
          checkProject: mineOnly,
          where: and(base, query.status ? eq(tasksTable.status, query.status) : isOpen()),
        })
      : [],
    wantsDone
      ? selectTaskRows(db, {
          ...list,
          checkProject: mineOnly,
          where: and(base, eq(tasksTable.status, "done"), gte(tasksTable.doneAt, since)),
          orderBy: [desc(tasksTable.doneAt), desc(tasksTable.id)],
        })
      : [],
    wantsDone ? hasOlderDone(db, auth.team.id, projectIds, base, since) : false,
  ]);
  // One lookup of projects and people for both.
  const summaries = await summarizeTasks(db, auth.team.id, [...openRows, ...doneRows], list.prefix);
  const doneIds = new Set(doneRows.map((row) => row.id));
  const open = summaries.filter((row) => !doneIds.has(row.id));
  const done = summaries.filter((row) => doneIds.has(row.id));
  // Short lists, so sorted here: D1 counts the rows SQLite sorts as rows read.
  open.sort(
    (a, b) =>
      Number(a.dueAt === null) - Number(b.dueAt === null) ||
      (a.dueAt ?? 0) - (b.dueAt ?? 0) ||
      a.id.localeCompare(b.id),
  );
  return c.json<ListTasksResponse>({
    tasks: [...open, ...done],
    olderDoneBefore: older ? since : null,
    olderDoneBeforeId: null,
  });
});

/**
 * Whether the list has done tasks finished before `since`. First the team's oldest finish, one index entry, which on
 * a young team settles it; then a probe with the list's own filters.
 */
async function hasOlderDone(
  db: Db,
  teamId: string,
  projectIds: string[],
  base: SQL | undefined,
  since: number,
) {
  const [oldest] = await db
    .select({ at: sql<number | null>`min(${tasksTable.doneAt})` })
    .from(tasksTable)
    .where(and(eq(tasksTable.teamId, teamId), eq(tasksTable.status, "done")));
  if (oldest?.at === null || oldest?.at === undefined || oldest.at >= since) return false;
  const probe = await db
    .select({ id: tasksTable.id })
    .from(tasksTable)
    .where(
      and(
        eq(tasksTable.teamId, teamId),
        isNull(tasksTable.archivedAt),
        inIds(tasksTable.projectId, projectIds),
        base,
        eq(tasksTable.status, "done"),
        // Unary plus: not a range SQLite should seek on. Nearly every done task is older than `since`, so any index
        // that narrows by assignee or project finds one at once.
        sql`+${tasksTable.doneAt} < ${since}`,
      ),
    )
    .limit(1);
  return probe.length > 0;
}

/**
 * One page of done tasks from a query that asked for one more than a page, newest first. The next page starts after
 * this page's last task, by when it was finished and then by id, so tasks finished at the same moment (a bulk close)
 * are neither skipped nor shown twice.
 */
function donePage(rows: TaskSummary[]): ListTasksResponse {
  if (rows.length <= DONE_PAGE_SIZE)
    return { tasks: rows, olderDoneBefore: null, olderDoneBeforeId: null };
  const page = rows.slice(0, DONE_PAGE_SIZE);
  const last = page[page.length - 1] as TaskSummary;
  return { tasks: page, olderDoneBefore: last.doneAt ?? 0, olderDoneBeforeId: last.id };
}

tasks.post("/", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createTaskRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();

  if (!(await auth.allowedProjectIds()).includes(body.projectId)) throw apiError(404, "not_found");

  // A member's own task needs no setting, so leaving out the assignee means "me".
  const assigneeId = body.assigneeId ?? (auth.member.role === "member" ? auth.member.id : null);
  await ensure(auth, "create_task", { projectId: body.projectId, assigneeId });
  if (assigneeId !== null) await checkAssignee(db, auth, assigneeId, body.projectId);
  const reviewerId = body.reviewerId === undefined ? auth.member.id : body.reviewerId;
  if (reviewerId !== null) await checkAssignee(db, auth, reviewerId, body.projectId);
  if (body.promptVersionId) await checkPromptVersion(db, auth.team.id, body.promptVersionId);
  const guideIds = await checkPickedGuides(db, auth, body.guideIds ?? []);
  if (body.skills?.length) await ensure(auth, "tag_skills");
  const skillIds = await resolveSkillRefs(
    db,
    { teamId: auth.team.id, memberId: auth.member.id },
    body.skills ?? [],
    now,
  );
  // Step 3.09: a draft from the Captured list. Only the member's own, and its files move across with it.
  const capture = body.captureId ? await findOwnCapture(db, auth, body.captureId) : null;
  const capturedFiles = capture ? await ownCaptureFiles(db, auth, [capture.id]) : [];

  const id = ulid(now);
  const remindBefore = body.remindBefore ?? true;
  const remindAtDeadline = body.remindAtDeadline ?? true;
  const dueAt = body.dueAt ?? null;
  const toRemind = remindersFor(
    { id, teamId: auth.team.id, assigneeId, dueAt, status: "todo", remindBefore, remindAtDeadline },
    now,
  );
  const numbering = nextTaskNumber(db, auth.team.id);
  await db.batch([
    numbering.bump,
    db.insert(tasksTable).values({
      id,
      teamId: auth.team.id,
      number: numbering.number,
      projectId: body.projectId,
      title: body.title,
      details: body.details || null,
      doneExampleMd: body.doneExample || null,
      assigneeId,
      reviewerId,
      createdBy: auth.member.id,
      priority: body.priority ?? "normal",
      dueAt,
      promptVersionId: body.promptVersionId ?? null,
      remindBefore,
      remindAtDeadline,
      via: auth.via,
      createdAt: now,
      updatedAt: now,
    }),
    ...toRemind.map((row) => db.insert(reminders).values(row)),
    addToSearch(db, {
      kind: "task",
      refId: id,
      teamId: auth.team.id,
      projectId: body.projectId,
      text: taskSearchText({ title: body.title, details: body.details || null }),
    }),
    ...(body.checklist ?? []).map((label, sort) =>
      db
        .insert(checklistItems)
        .values({ id: ulid(now), teamId: auth.team.id, taskId: id, label, sort }),
    ),
    ...guideIds.map((guideId) =>
      db.insert(taskGuides).values({ teamId: auth.team.id, taskId: id, guideId }),
    ),
    ...insertTaskSkills(db, auth.team.id, id, skillIds),
    ...capturedFiles.flatMap((file) => [
      db.insert(attachments).values({
        id: file.id,
        teamId: auth.team.id,
        taskId: id,
        r2Key: file.r2Key,
        filename: file.filename,
        size: file.size,
        type: file.type,
        uploadedBy: auth.member.id,
        createdAt: file.createdAt,
      }),
      addToSearch(db, {
        kind: "file",
        refId: file.id,
        teamId: auth.team.id,
        projectId: body.projectId,
        text: file.filename,
      }),
    ]),
    // The draft and its file rows go; the files themselves now belong to the task.
    ...(capture
      ? [
          db
            .delete(captures)
            .where(
              and(
                eq(captures.id, capture.id),
                eq(captures.teamId, auth.team.id),
                eq(captures.memberId, auth.member.id),
              ),
            ),
        ]
      : []),
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "task.created", id, now),
  ]);
  const [saved] = await db
    .select({ number: tasksTable.number })
    .from(tasksTable)
    .where(and(eq(tasksTable.id, id), eq(tasksTable.teamId, auth.team.id)));
  const key = taskKey(auth.team.taskPrefix, saved?.number ?? 0);
  if (body.notifyAssignee !== false) {
    await notifyAboutTask(runtimeFor(c), auth, { id, projectId: body.projectId }, [assigneeId], {
      kind: "assigned",
      title: auth.member.name,
      body: `assigned you "${body.title}"`,
    });
  }
  return c.json({ id, key, assigneeId }, 201);
});

tasks.get("/:id", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  const teamId = auth.team.id;
  const actor = await actorFor(auth);

  // Not in the batch below: batched results are keyed by column name, and this query has several called "id" and "title".
  const [summary] = await selectTaskSummaries(db, {
    teamId,
    projectIds: [task.projectId],
    where: eq(tasksTable.id, task.id),
  });
  const [items, commentRows, mentionRows, [creator], [prompt], fileRows, [reviewer]] =
    await db.batch([
      db
        .select()
        .from(checklistItems)
        .where(and(eq(checklistItems.taskId, task.id), eq(checklistItems.teamId, teamId)))
        .orderBy(asc(checklistItems.sort), asc(checklistItems.id)),
      db
        .select({
          id: comments.id,
          authorId: comments.authorId,
          authorName: members.name,
          body: comments.body,
          createdAt: comments.createdAt,
          via: comments.via,
        })
        .from(comments)
        .innerJoin(members, eq(members.id, comments.authorId))
        .where(and(eq(comments.taskId, task.id), eq(comments.teamId, teamId)))
        .orderBy(desc(comments.id))
        .limit(MAX_COMMENTS),
      db
        .select({ commentId: mentions.commentId, id: members.id, name: members.name })
        .from(mentions)
        .innerJoin(comments, eq(comments.id, mentions.commentId))
        .innerJoin(members, eq(members.id, mentions.memberId))
        .where(and(eq(comments.taskId, task.id), eq(mentions.teamId, teamId))),
      db
        .select({ name: members.name })
        .from(members)
        .where(and(eq(members.id, task.createdBy), eq(members.teamId, teamId))),
      db
        .select({ version: promptVersions.version, promptId: prompts.id })
        .from(promptVersions)
        .innerJoin(prompts, eq(prompts.id, promptVersions.promptId))
        .where(
          and(eq(promptVersions.id, task.promptVersionId ?? ""), eq(promptVersions.teamId, teamId)),
        ),
      db
        .select({
          id: attachments.id,
          filename: attachments.filename,
          size: attachments.size,
          type: attachments.type,
          uploadedBy: attachments.uploadedBy,
          uploadedByName: members.name,
          createdAt: attachments.createdAt,
          submissionId: attachments.submissionId,
        })
        .from(attachments)
        .innerJoin(members, eq(members.id, attachments.uploadedBy))
        .where(and(eq(attachments.taskId, task.id), eq(attachments.teamId, teamId)))
        .orderBy(asc(attachments.id)),
      db
        .select({ name: members.name })
        .from(members)
        .where(and(eq(members.id, task.reviewerId ?? ""), eq(members.teamId, teamId))),
    ]);
  if (!summary) throw apiError(404, "not_found");
  const resolved = await resolveTaskGuides(db, auth, task);

  return c.json<TaskDetail>({
    ...summary,
    details: task.details,
    doneExample: task.doneExampleMd,
    reviewerId: task.reviewerId,
    reviewerName: reviewer?.name ?? null,
    createdByName: creator?.name ?? "",
    via: task.via,
    projectPath: await loadProjectPath(db, auth, task.projectId),
    promptVersionId: task.promptVersionId,
    promptVersion: prompt?.version ?? null,
    checklist: items.map(({ id, label, done, sort }) => ({ id, label, done, sort })),
    review: await loadTaskReview(db, teamId, actor, task),
    checklistDone: items.filter((item) => item.done).length,
    checklistTotal: items.length,
    comments: commentRows.toReversed().map((comment) => ({
      ...comment,
      mentions: mentionRows
        .filter((m) => m.commentId === comment.id)
        .map(({ id, name }) => ({ id, name })),
    })),
    files: fileRows,
    guides: resolved,
    // Picked guides that were archived since drop out of the block; the editor shows only the live ones.
    guideIds: resolved.filter((guide) => guide.source === "linked").map((guide) => guide.id),
    skills: await loadTaskSkills(db, teamId, task.id),
    people: await loadPeopleWhoCanSee(db, teamId, task.projectId),
    remindBefore: task.remindBefore,
    remindAtDeadline: task.remindAtDeadline,
    can: {
      edit: can(actor, "edit_task", taskResource(task, "details")),
      work: can(actor, "edit_task", taskResource(task, "status")),
      assign:
        can(actor, "assign_task", { projectId: task.projectId }) ||
        (task.createdBy === actor.id &&
          can(actor, "create_task", { projectId: task.projectId, assigneeId: null })),
      comment: can(actor, "comment"),
    },
  });
});

tasks.patch("/:id", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, updateTaskRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));

  const { status, doneExample, ...fields } = body;
  if (Object.keys(fields).length > 0 || doneExample !== undefined)
    await ensure(auth, "edit_task", taskResource(task, "details"));
  if (status !== undefined) {
    // Step 1.13: who may move it depends on the review loop. The named reviewer counts, even without edit rights.
    const who = moverFor(await actorFor(auth), task);
    if (!who.works && !who.reviews) await ensure(auth, "edit_task", taskResource(task, "status"));
    if (!canMoveStatus(task.status, status, who)) throw apiError(409, "status_not_allowed");
  }
  if (fields.assigneeId !== undefined && fields.assigneeId !== task.assigneeId) {
    const projectId = fields.projectId ?? task.projectId;
    // Whoever made a task may hand it to anyone they could have made it for.
    const actor = await actorFor(auth);
    const asCreator =
      task.createdBy === actor.id &&
      can(actor, "create_task", { projectId, assigneeId: fields.assigneeId });
    if (!asCreator) await ensure(auth, "assign_task", { projectId });
  }
  // Moving it needs the same right where it lands.
  if (fields.projectId !== undefined && fields.projectId !== task.projectId) {
    await ensure(auth, "edit_task", {
      ...taskResource(task, "details"),
      projectId: fields.projectId,
    });
  }

  if (fields.projectId && !(await auth.allowedProjectIds()).includes(fields.projectId)) {
    throw apiError(404, "not_found");
  }
  // Moving the task can leave its assignee unable to see it, so check the pair that will be saved.
  const assigneeId = fields.assigneeId === undefined ? task.assigneeId : fields.assigneeId;
  const projectId = fields.projectId ?? task.projectId;
  if (assigneeId !== null && (fields.assigneeId !== undefined || fields.projectId !== undefined)) {
    await checkAssignee(db, auth, assigneeId, projectId);
  }
  // The same for whoever checks the work.
  const reviewerId = fields.reviewerId === undefined ? task.reviewerId : fields.reviewerId;
  if (reviewerId !== null && (fields.reviewerId !== undefined || fields.projectId !== undefined)) {
    await checkAssignee(db, auth, reviewerId, projectId);
  }
  if (fields.promptVersionId) await checkPromptVersion(db, auth.team.id, fields.promptVersionId);

  const statusChange =
    status !== undefined && status !== task.status
      ? { status, doneAt: status === "done" ? now : null }
      : {};

  const updateTask = db
    .update(tasksTable)
    .set({
      ...fields,
      ...(doneExample === undefined ? {} : { doneExampleMd: doneExample || null }),
      ...statusChange,
      updatedAt: now,
    })
    .where(and(eq(tasksTable.id, task.id), eq(tasksTable.teamId, auth.team.id)));
  const textChanged = fields.title !== undefined || fields.details !== undefined;
  const moved = fields.projectId !== undefined && fields.projectId !== task.projectId;
  const childMoves = moved
    ? [
        ...(await moveTaskChildren(db, auth.team.id, task.id, projectId)),
        ...(await moveTaskDecisions(db, auth.team.id, task.id, projectId)),
      ]
    : [];
  const remindersChange =
    fields.dueAt !== undefined ||
    fields.assigneeId !== undefined ||
    fields.remindBefore !== undefined ||
    fields.remindAtDeadline !== undefined ||
    statusChange.status !== undefined;
  const changed = Object.keys(body).filter(
    (field) => field !== "status" || statusChange.status !== undefined,
  );
  await db.batch([
    updateTask,
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "task.updated", task.id, now, {
      fields: changed,
      ...(statusChange.status === undefined ? {} : { status: statusChange.status }),
    }),
    ...(textChanged || moved
      ? [
          removeFromSearch(db, task.id),
          addToSearch(db, {
            kind: "task",
            refId: task.id,
            teamId: auth.team.id,
            projectId,
            text: taskSearchText({
              title: fields.title ?? task.title,
              details: fields.details === undefined ? task.details : fields.details,
            }),
          }),
        ]
      : []),
    ...childMoves,
    ...(remindersChange
      ? rewriteReminders(
          db,
          {
            id: task.id,
            teamId: auth.team.id,
            assigneeId,
            dueAt: fields.dueAt === undefined ? task.dueAt : fields.dueAt,
            status: statusChange.status ?? task.status,
            remindBefore: fields.remindBefore ?? task.remindBefore,
            remindAtDeadline: fields.remindAtDeadline ?? task.remindAtDeadline,
          },
          now,
        )
      : []),
  ]);

  const saved = { id: task.id, projectId };
  const title = fields.title ?? task.title;
  if (assigneeId !== task.assigneeId) {
    await notifyAboutTask(runtimeFor(c), auth, saved, [assigneeId], {
      kind: "assigned",
      title: auth.member.name,
      body: `assigned you "${title}"`,
    });
    // The person it was taken from would otherwise find it gone from their list without a word.
    await notifyAboutTask(runtimeFor(c), auth, saved, [task.assigneeId], {
      kind: "assigned",
      title: auth.member.name,
      body: `took you off "${title}"`,
    });
  } else if (fields.dueAt !== undefined && fields.dueAt !== task.dueAt) {
    // A new assignee already hears about the whole task, deadline included.
    await notifyAboutTask(runtimeFor(c), auth, saved, [assigneeId], {
      kind: "deadline",
      title: auth.member.name,
      body:
        fields.dueAt === null
          ? `removed the deadline of "${title}"`
          : `moved the deadline of "${title}" to ${formatZonedDateTime(fields.dueAt, auth.team.timezone)}`,
    });
  }
  if (statusChange.status === "doing") {
    await notifyAboutTask(runtimeFor(c), auth, saved, [task.createdBy], {
      kind: "started",
      title: auth.member.name,
      body: `started "${title}"`,
    });
  } else if (statusChange.status === "done") {
    await notifyAboutTask(runtimeFor(c), auth, saved, [task.createdBy], {
      kind: "done",
      title: auth.member.name,
      body: `finished "${title}"`,
    });
  }
  return c.json({ ok: true });
});

/** Hands the work in for review (step 1.13). Only the assignee, and only when the task has a reviewer. */
tasks.post("/:id/submit", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, submitTaskRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  const actor = await actorFor(auth);

  if (task.assigneeId !== actor.id || !can(actor, "submit_work")) throw apiError(403, "forbidden");
  if (task.reviewerId === null) throw apiError(409, "no_reviewer");
  if (!maySubmit(actor, task)) throw apiError(409, "status_not_allowed");

  const [[rounds], [unchecked]] = await db.batch([
    db
      .select({ n: count() })
      .from(submissions)
      .where(and(eq(submissions.taskId, task.id), eq(submissions.teamId, auth.team.id))),
    db
      .select({ n: count() })
      .from(checklistItems)
      .where(
        and(
          eq(checklistItems.taskId, task.id),
          eq(checklistItems.teamId, auth.team.id),
          eq(checklistItems.done, false),
        ),
      ),
  ]);
  const round = (rounds?.n ?? 0) + 1;
  const submissionId = ulid(now);

  // Files handed in must be on this task, uploaded by the person handing in, and not handed in before.
  if (body.fileIds.length > 0) {
    const handedIn = await db
      .select({ id: attachments.id })
      .from(attachments)
      .where(
        and(
          eq(attachments.teamId, auth.team.id),
          eq(attachments.taskId, task.id),
          eq(attachments.uploadedBy, actor.id),
          isNull(attachments.submissionId),
          inArray(attachments.id, body.fileIds),
        ),
      );
    if (handedIn.length !== body.fileIds.length) throw apiError(400, "bad_files");
  }

  await db
    .batch([
      // Goes first: a second hand-in racing this one for the same round fails here, before the task changes.
      db.insert(submissions).values({
        id: submissionId,
        teamId: auth.team.id,
        taskId: task.id,
        memberId: actor.id,
        noteMd: body.note,
        links: body.links,
        round,
        createdAt: now,
      }),
      db
        .update(tasksTable)
        .set({ status: "submitted", doneAt: null, updatedAt: now })
        .where(and(eq(tasksTable.id, task.id), eq(tasksTable.teamId, auth.team.id))),
      db
        .update(attachments)
        .set({ submissionId })
        .where(
          and(
            eq(attachments.teamId, auth.team.id),
            eq(attachments.taskId, task.id),
            eq(attachments.uploadedBy, actor.id),
            isNull(attachments.submissionId),
            inArray(attachments.id, body.fileIds.length > 0 ? body.fileIds : [""]),
          ),
        ),
      touchTeam(db, auth.team.id, now),
      audit(db, auth, "task.submitted", task.id, now, {
        round,
        links: body.links.length,
        ...(body.fileIds.length > 0 && { files: body.fileIds.length }),
      }),
      // Handed in, so the deadline reminders stop.
      ...rewriteReminders(db, { ...task, status: "submitted" }, now),
    ])
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) throw apiError(409, "edited_elsewhere");
      throw error;
    });

  await notifyAboutTask(runtimeFor(c), auth, task, [task.reviewerId], {
    kind: "submitted",
    title: auth.member.name,
    body: `handed in "${task.title}" for review`,
  });
  return c.json<SubmitTaskResponse>({ round, uncheckedItems: unchecked?.n ?? 0 });
});

/** Approves the latest hand-in or asks for changes (step 1.13). */
tasks.post("/:id/review", async (c) => {
  const auth = c.var.auth;
  const body: Required<ReviewTaskRequest> = await parseJson(c, reviewTaskRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  const actor = await actorFor(auth);

  if (!mayReview(actor, task)) throw apiError(403, "forbidden");
  if (task.status !== "submitted") throw apiError(409, "status_not_allowed");
  // Step 5.12: an applicant's trial. The answer goes on their hand-in, and they're emailed to come and read it.
  const applicant = await trialApplicantOf(db, auth.team.id, task.id);
  if (applicant) return c.json(await reviewTrial(c, auth, task, applicant, body, now));
  const [latest] = await db
    .select({ id: submissions.id, round: submissions.round })
    .from(submissions)
    .where(and(eq(submissions.taskId, task.id), eq(submissions.teamId, auth.team.id)))
    .orderBy(desc(submissions.round))
    .limit(1);
  if (!latest) throw apiError(409, "status_not_allowed");

  const approved = body.decision === "approved";
  const status = approved ? "done" : "changes_requested";
  // Kept from the first approval, so reopening and approving again doesn't change it.
  const acceptedFirstTime = approved
    ? (task.acceptedFirstTime ?? latest.round === 1)
    : task.acceptedFirstTime;

  await db
    .batch([
      // Goes first: one review per hand-in, so a second reviewer answering at the same time fails here.
      db.insert(reviews).values({
        id: ulid(now),
        teamId: auth.team.id,
        submissionId: latest.id,
        reviewerId: actor.id,
        decision: body.decision,
        noteMd: body.note,
        createdAt: now,
      }),
      db
        .update(tasksTable)
        .set({ status, doneAt: approved ? now : null, acceptedFirstTime, updatedAt: now })
        .where(and(eq(tasksTable.id, task.id), eq(tasksTable.teamId, auth.team.id))),
      touchTeam(db, auth.team.id, now),
      audit(db, auth, "task.reviewed", task.id, now, {
        decision: body.decision,
        round: latest.round,
      }),
      // Sent back with changes, so the deadline counts again; approved, so it doesn't.
      ...rewriteReminders(db, { ...task, status }, now),
    ])
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) throw apiError(409, "already_reviewed");
      throw error;
    });

  await notifyAboutTask(runtimeFor(c), auth, task, [task.assigneeId], {
    kind: "reviewed",
    title: auth.member.name,
    body: approved ? `approved "${task.title}"` : `asked for changes on "${task.title}"`,
  });
  return c.json({ status, acceptedFirstTime: acceptedFirstTime === true });
});

/** Replaces the guides picked for a task. Sharing a guide here needs the right to edit the task and to read the guide. */
tasks.put("/:id/guides", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, setTaskGuidesRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  await ensure(auth, "edit_task", taskResource(task, "details"));
  const current = await db
    .select({ guideId: taskGuides.guideId })
    .from(taskGuides)
    .where(and(eq(taskGuides.taskId, task.id), eq(taskGuides.teamId, auth.team.id)));
  const guideIds = await checkPickedGuides(
    db,
    auth,
    body.guideIds,
    current.map((row) => row.guideId),
  );
  await db.batch([
    ...replacePickedGuides(db, auth.team.id, task.id, guideIds),
    db
      .update(tasksTable)
      .set({ updatedAt: now })
      .where(and(eq(tasksTable.id, task.id), eq(tasksTable.teamId, auth.team.id))),
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "task.guides_set", task.id, now, { guideIds }),
  ]);
  return c.json({ guideIds });
});

/** Replaces a task's skills (step 2.10): picked from the team's list or typed in. Needs the right to edit the task. */
tasks.put("/:id/skills", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, setTaskSkillsRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  await ensure(auth, "edit_task", taskResource(task, "details"));
  await ensure(auth, "tag_skills");
  const skillIds = await resolveSkillRefs(
    db,
    { teamId: auth.team.id, memberId: auth.member.id },
    body.skills,
    now,
  );
  await db.batch([
    ...replaceTaskSkills(db, auth.team.id, task.id, skillIds),
    db
      .update(tasksTable)
      .set({ updatedAt: now })
      .where(and(eq(tasksTable.id, task.id), eq(tasksTable.teamId, auth.team.id))),
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "task.skills_set", task.id, now, { skillIds }),
  ]);
  return c.json({ skills: await loadTaskSkills(db, auth.team.id, task.id) });
});

tasks.post("/:id/archive", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  await ensure(auth, "edit_task", taskResource(task, "details"));
  const childRemovals = await removeTaskChildren(db, auth.team.id, task.id);

  await db.batch([
    db
      .update(tasksTable)
      .set({ archivedAt: now, updatedAt: now })
      .where(and(eq(tasksTable.id, task.id), eq(tasksTable.teamId, auth.team.id))),
    clearReminders(db, { id: task.id, teamId: auth.team.id }),
    removeFromSearch(db, task.id),
    ...childRemovals,
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "task.archived", task.id, now),
  ]);
  return c.json({ ok: true });
});

tasks.post("/:id/checklist", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, addChecklistItemRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  // Adding an item changes what the task is; only ticking is open to the person doing it.
  await ensure(auth, "edit_task", taskResource(task, "details"));

  const [last] = await db
    .select({ sort: sql<number>`COALESCE(MAX(${checklistItems.sort}), -1)` })
    .from(checklistItems)
    .where(and(eq(checklistItems.taskId, task.id), eq(checklistItems.teamId, auth.team.id)));

  const id = ulid(now);
  await db.batch([
    db.insert(checklistItems).values({
      id,
      teamId: auth.team.id,
      taskId: task.id,
      label: body.label,
      sort: (last?.sort ?? -1) + 1,
    }),
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "checklist.added", task.id, now, { item: id }),
  ]);
  return c.json({ id }, 201);
});

async function findChecklistItem(db: Db, auth: AuthContext, taskId: string, rawId: string) {
  const id = idSchema.safeParse(rawId);
  if (!id.success) throw apiError(404, "not_found");
  const [item] = await db
    .select({ id: checklistItems.id })
    .from(checklistItems)
    .where(
      and(
        eq(checklistItems.id, id.data),
        eq(checklistItems.taskId, taskId),
        eq(checklistItems.teamId, auth.team.id),
      ),
    );
  if (!item) throw apiError(404, "not_found");
  return item;
}

tasks.patch("/:id/checklist/:itemId", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, updateChecklistItemRequestSchema);
  const db = getDb(c.env);
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  const part = body.label === undefined ? "checklist" : "details";
  await ensure(auth, "edit_task", taskResource(task, part));
  const item = await findChecklistItem(db, auth, task.id, c.req.param("itemId"));
  const now = Date.now();

  await db.batch([
    db
      .update(checklistItems)
      .set(body)
      .where(and(eq(checklistItems.id, item.id), eq(checklistItems.teamId, auth.team.id))),
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "checklist.updated", task.id, now, {
      item: item.id,
      fields: Object.keys(body),
    }),
  ]);
  return c.json({ ok: true });
});

tasks.delete("/:id/checklist/:itemId", async (c) => {
  const auth = c.var.auth;
  const db = getDb(c.env);
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  await ensure(auth, "edit_task", taskResource(task, "details"));
  const item = await findChecklistItem(db, auth, task.id, c.req.param("itemId"));
  const now = Date.now();

  await db.batch([
    db
      .delete(checklistItems)
      .where(and(eq(checklistItems.id, item.id), eq(checklistItems.teamId, auth.team.id))),
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "checklist.removed", task.id, now, { item: item.id }),
  ]);
  return c.json({ ok: true });
});

tasks.post("/:id/comments", async (c) => {
  const auth = c.var.auth;
  const body = await parseJson(c, createCommentRequestSchema);
  const db = getDb(c.env);
  const now = Date.now();
  const task = await findVisibleTask(db, auth, c.req.param("id"));
  await ensure(auth, "comment");

  const people = await loadPeopleWhoCanSee(db, auth.team.id, task.projectId);
  const mentioned = findMentionIds(body.body, people);

  const id = ulid(now);
  await db.batch([
    db.insert(comments).values({
      id,
      teamId: auth.team.id,
      taskId: task.id,
      authorId: auth.member.id,
      body: body.body,
      via: auth.via,
      createdAt: now,
    }),
    ...mentioned.map((memberId) =>
      db.insert(mentions).values({ teamId: auth.team.id, commentId: id, memberId }),
    ),
    addToSearch(db, {
      kind: "comment",
      refId: id,
      teamId: auth.team.id,
      projectId: task.projectId,
      text: body.body,
    }),
    touchTeam(db, auth.team.id, now),
    audit(db, auth, "comment.added", task.id, now, { comment: id, mentions: mentioned.length }),
  ]);

  // Someone mentioned hears about it once, as a mention.
  const words = snippet(body.body);
  await notifyAboutTask(runtimeFor(c), auth, task, mentioned, {
    kind: "mention",
    title: auth.member.name,
    body: `mentioned you on "${task.title}": ${words}`,
    pushBody: `mentioned you on "${task.title}"`,
  });
  await notifyAboutTask(
    runtimeFor(c),
    auth,
    task,
    [task.assigneeId, task.createdBy].filter((id) => id === null || !mentioned.includes(id)),
    {
      kind: "comment",
      title: auth.member.name,
      body: `on "${task.title}": ${words}`,
      pushBody: `commented on "${task.title}"`,
    },
  );
  return c.json({ id, mentions: mentioned }, 201);
});
