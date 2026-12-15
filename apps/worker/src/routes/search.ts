import {
  type SearchResponse,
  searchQuerySchema,
  searchTokens,
  taskKey,
  taskKeySchema,
} from "@tishu/shared";
import { allowed as allowedTo } from "../auth/permissions";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { Hono } from "hono";
import { inIds } from "../auth/access";
import { takeAttempt, type ThrottleRule } from "../auth/throttle";
import { type Db, getDb } from "../db/client";
import {
  attachments,
  checkins,
  comments,
  decisions,
  guides,
  members,
  projects,
  prompts,
  tasks,
} from "../db/schema";
import { readableOnly } from "../lib/guides";
import { apiError, parseQuery } from "../lib/http";
import { filterIn, sameTeam } from "../lib/query-hints";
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
export const ftsQuery = (tokens: string[]) =>
  `text : (${tokens.map((t) => `"${t}"*`).join(" AND ")})`;

/** Keeps the order the search ranked them in. */
const inOrder = <T extends { id: string }>(rows: T[], ids: string[]) =>
  [...rows].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));

/**
 * A search that is only a task key, such as KOV-42 or kov-42, finds that task when it's this team's prefix and a task
 * they may open. Anything else is no jump, the same as a key that doesn't exist.
 */
export async function findByKey(
  db: Db,
  team: { id: string; taskPrefix: string | null },
  allowed: string[],
  q: string,
): Promise<SearchResponse["jump"]> {
  const key = taskKeySchema.safeParse(q.trim());
  const prefix = team.taskPrefix ?? "TSK";
  if (!key.success || key.data.prefix !== prefix) return null;
  const [task] = await db
    .select({ id: tasks.id, title: tasks.title, number: tasks.number })
    .from(tasks)
    .where(
      and(
        eq(tasks.teamId, team.id),
        eq(tasks.number, key.data.number),
        isNull(tasks.archivedAt),
        inIds(tasks.projectId, allowed),
      ),
    );
  return task ? { id: task.id, key: taskKey(prefix, key.data.number), title: task.title } : null;
}

export const search = new Hono<AppEnv>();

search.get("/", async (c) => {
  const auth = c.var.auth;
  const { member, team, allowedProjectIds } = auth;
  const { q } = parseQuery(c, searchQuerySchema);
  const tokens = searchTokens(q);
  const empty: SearchResponse = {
    tokens,
    jump: null,
    tasks: [],
    prompts: [],
    guides: [],
    checkins: [],
    comments: [],
    files: [],
    decisions: [],
  };
  if (tokens.length === 0) return c.json(empty);

  const db = getDb(c.env);
  if (!(await takeAttempt(db, searchRule(member.id), Date.now()))) {
    throw apiError(429, "too_many_searches");
  }

  const allowed = await allowedProjectIds();
  // Rows with no project (prompts, team guides) are the whole team's, but not a guest's: guests see only what they're
  // given (fixed decision 7).
  const seesLibrary = await allowedTo(c.var.auth, "see_team_library");
  const teamWide = seesLibrary ? sql`project_id IS NULL` : sql`0`;
  const seesDecisions = await allowedTo(c.var.auth, "see_decisions");
  const hits = await db.all<{ kind: string; ref_id: string }>(sql`
    SELECT kind, ref_id FROM search_index
    WHERE search_index MATCH ${ftsQuery(tokens)}
      AND team_id = ${team.id}
      AND (${teamWide} OR project_id IN (SELECT value FROM json_each(${JSON.stringify(allowed)})))
    ORDER BY rank
    LIMIT ${MAX_HITS}`);
  const idsOf = (kind: string) => hits.filter((hit) => hit.kind === kind).map((hit) => hit.ref_id);
  const [taskIds, promptIds, guideIds, checkinIds, commentIds, fileIds, decisionIds] = [
    idsOf("task"),
    idsOf("prompt"),
    idsOf("guide"),
    idsOf("checkin"),
    idsOf("comment"),
    idsOf("file"),
    idsOf("decision"),
  ];

  // Every result comes from its real table, under the same team, project and archived rules as anywhere else, so a stale index row shows nothing.
  const [jump, taskRows, promptRows, guideRows, checkinRows, commentRows, fileRows, decisionRows] =
    await Promise.all([
      findByKey(db, team, allowed, q),
      taskIds.length === 0
        ? []
        : selectTaskSummaries(db, {
            teamId: team.id,
            projectIds: allowed,
            ids: taskIds,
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
      guideIds.length === 0
        ? []
        : db
            .select({
              id: guides.id,
              title: guides.title,
              projectId: guides.projectId,
              projectName: projects.name,
            })
            .from(guides)
            .leftJoin(projects, eq(projects.id, guides.projectId))
            .where(
              and(
                eq(guides.teamId, team.id),
                isNull(guides.archivedAt),
                inIds(guides.id, guideIds),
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
                sameTeam(checkins.teamId, team.id),
                filterIn(checkins.projectId, allowed),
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
                sameTeam(comments.teamId, team.id),
                isNull(tasks.archivedAt),
                filterIn(tasks.projectId, allowed),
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
                sameTeam(attachments.teamId, team.id),
                isNull(tasks.archivedAt),
                filterIn(tasks.projectId, allowed),
                inIds(attachments.id, fileIds),
              ),
            ),
      // Decisions (step 3.04): the team's own, or in a project they can open. Guests never get here: they lack see_team_library and see_decisions.
      decisionIds.length === 0 || !seesDecisions
        ? []
        : db
            .select({
              id: decisions.id,
              title: decisions.title,
              projectName: projects.name,
              decidedOn: decisions.decidedOn,
              superseded: sql<number>`EXISTS (SELECT 1 FROM decisions newer WHERE newer.supersedes_id = ${decisions.id})`,
            })
            .from(decisions)
            .leftJoin(projects, eq(projects.id, decisions.projectId))
            .where(
              and(
                eq(decisions.teamId, team.id),
                or(isNull(decisions.projectId), inIds(decisions.projectId, allowed)),
                inIds(decisions.id, decisionIds),
              ),
            ),
    ]);

  const readableGuides = await readableOnly(auth, guideRows);
  return c.json<SearchResponse>({
    tokens,
    jump,
    tasks: inOrder(taskRows, taskIds).map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      dueAt: task.dueAt,
      doneAt: task.doneAt,
      projectName: task.projectName,
      assigneeName: task.assigneeName,
    })),
    prompts: seesLibrary ? inOrder(promptRows, promptIds) : [],
    guides: inOrder(readableGuides, guideIds).map(({ id, title, projectName }) => ({
      id,
      title,
      projectName,
    })),
    checkins: inOrder(checkinRows, checkinIds).map(({ done, blocked, next, ...checkin }) => ({
      ...checkin,
      text: checkinSearchText({ done, blocked, next }),
    })),
    comments: inOrder(commentRows, commentIds),
    files: inOrder(fileRows, fileIds),
    decisions: inOrder(decisionRows, decisionIds).map((decision) => ({
      ...decision,
      superseded: Boolean(decision.superseded),
    })),
  });
});
