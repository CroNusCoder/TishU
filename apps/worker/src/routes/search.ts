import { type SearchResponse, searchQuerySchema, searchTokens } from "@tishu/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { inIds } from "../auth/access";
import { takeAttempt, type ThrottleRule } from "../auth/throttle";
import { getDb } from "../db/client";
import { attachments, checkins, comments, members, projects, prompts, tasks } from "../db/schema";
import { apiError, parseQuery } from "../lib/http";
import { selectTaskSummaries } from "../lib/task-summaries";
import { checkinSearchText } from "../search";
import type { AppEnv } from "../types";

const MAX_HITS = 50;

// Tech-plan §12: search and upload are rate-limited per person. The screen waits for a pause in typing, so this is well above real use.
const searchRule = (memberId: string): ThrottleRule => ({
  key: `search:member:${memberId}`,
  limit: 60,
  windowMs: 60 * 1000,
});

/** Tokens are letters and numbers only, and each is quoted, so this can't carry FTS5 syntax. `*` makes `mcq` find `MCQs`. */
const ftsQuery = (tokens: string[]) => `text : (${tokens.map((t) => `"${t}"*`).join(" AND ")})`;

/** Keeps the order the search ranked them in. */
const inOrder = <T extends { id: string }>(rows: T[], ids: string[]) =>
  [...rows].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));

export const search = new Hono<AppEnv>();

search.get("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const { q } = parseQuery(c, searchQuerySchema);
  const tokens = searchTokens(q);
  const empty: SearchResponse = {
    tokens,
    tasks: [],
    prompts: [],
    checkins: [],
    comments: [],
    files: [],
  };
  if (tokens.length === 0) return c.json(empty);

  const db = getDb(c.env);
  if (!(await takeAttempt(db, searchRule(member.id), Date.now()))) {
    throw apiError(429, "too_many_searches");
  }

  const allowed = await allowedProjectIds();
  const hits = await db.all<{ kind: string; ref_id: string }>(sql`
    SELECT kind, ref_id FROM search_index
    WHERE search_index MATCH ${ftsQuery(tokens)}
      AND team_id = ${team.id}
      AND (project_id IS NULL OR project_id IN (SELECT value FROM json_each(${JSON.stringify(allowed)})))
    ORDER BY rank
    LIMIT ${MAX_HITS}`);
  const idsOf = (kind: string) => hits.filter((hit) => hit.kind === kind).map((hit) => hit.ref_id);
  const [taskIds, promptIds, checkinIds, commentIds, fileIds] = [
    idsOf("task"),
    idsOf("prompt"),
    idsOf("checkin"),
    idsOf("comment"),
    idsOf("file"),
  ];

  // Every result comes from its real table, under the same team, project and archived rules as anywhere else, so a stale index row shows nothing.
  const [taskRows, promptRows, checkinRows, commentRows, fileRows] = await Promise.all([
    taskIds.length === 0
      ? []
      : selectTaskSummaries(db, {
          teamId: team.id,
          projectIds: allowed,
          where: inIds(tasks.id, taskIds),
        }),
    promptIds.length === 0
      ? []
      : db
          .select({
            id: prompts.id,
            title: prompts.title,
            tag: prompts.tag,
            currentVersion: prompts.currentVersion,
          })
          .from(prompts)
          .where(
            and(
              eq(prompts.teamId, team.id),
              isNull(prompts.archivedAt),
              inIds(prompts.id, promptIds),
            ),
          ),
    checkinIds.length === 0
      ? []
      : db
          .select({
            id: checkins.id,
            memberName: members.name,
            projectName: projects.name,
            done: checkins.done,
            blocked: checkins.blocked,
            next: checkins.next,
            createdAt: checkins.createdAt,
          })
          .from(checkins)
          .innerJoin(members, eq(members.id, checkins.memberId))
          .innerJoin(projects, eq(projects.id, checkins.projectId))
          .where(
            and(
              eq(checkins.teamId, team.id),
              inIds(checkins.projectId, allowed),
              inIds(checkins.id, checkinIds),
            ),
          ),
    commentIds.length === 0
      ? []
      : db
          .select({
            id: comments.id,
            taskId: comments.taskId,
            taskTitle: tasks.title,
            authorId: comments.authorId,
            authorName: members.name,
            body: comments.body,
            createdAt: comments.createdAt,
          })
          .from(comments)
          .innerJoin(tasks, eq(tasks.id, comments.taskId))
          .innerJoin(members, eq(members.id, comments.authorId))
          .where(
            and(
              eq(comments.teamId, team.id),
              isNull(tasks.archivedAt),
              inIds(tasks.projectId, allowed),
              inIds(comments.id, commentIds),
            ),
          ),
    fileIds.length === 0
      ? []
      : db
          .select({
            id: attachments.id,
            taskId: attachments.taskId,
            taskTitle: tasks.title,
            filename: attachments.filename,
            size: attachments.size,
          })
          .from(attachments)
          .innerJoin(tasks, eq(tasks.id, attachments.taskId))
          .where(
            and(
              eq(attachments.teamId, team.id),
              isNull(tasks.archivedAt),
              inIds(tasks.projectId, allowed),
              inIds(attachments.id, fileIds),
            ),
          ),
  ]);

  return c.json<SearchResponse>({
    tokens,
    tasks: inOrder(taskRows, taskIds).map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      dueAt: task.dueAt,
      doneAt: task.doneAt,
      projectName: task.projectName,
      assigneeName: task.assigneeName,
    })),
    prompts: inOrder(promptRows, promptIds),
    checkins: inOrder(checkinRows, checkinIds).map(({ done, blocked, next, ...checkin }) => ({
      ...checkin,
      text: checkinSearchText({ done, blocked, next }),
    })),
    comments: inOrder(commentRows, commentIds),
    files: inOrder(fileRows, fileIds),
  });
});
