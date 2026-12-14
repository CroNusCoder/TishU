import { and, eq, sql } from "drizzle-orm";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import type { Db } from "./db/client";
import { attachments, comments, decisions } from "./db/schema";

// Statements that keep `search_index` matching what's saved. Put them in the same batch as the save.
// `ref_id` is an indexed column so a row can be found by MATCH: an unindexed FTS5 column would scan the table on every save.

export type SearchKind = "task" | "prompt" | "guide" | "comment" | "checkin" | "file" | "decision";

// Described here and not in db/schema.ts, so drizzle-kit doesn't try to make it: it's an FTS5 table, created by migration 0004. Drizzle's D1
// batch can't take raw statements with parameters, so these go through its query builder.
const searchIndex = sqliteTable("search_index", {
  kind: text("kind").notNull(),
  refId: text("ref_id").notNull(),
  teamId: text("team_id").notNull(),
  projectId: text("project_id"),
  text: text("text").notNull(),
});

const rowsFor = (refId: string) =>
  sql`rowid IN (SELECT rowid FROM search_index WHERE search_index MATCH ${`ref_id : "${refId}"`})`;

export const addToSearch = (
  db: Db,
  entry: {
    kind: SearchKind;
    refId: string;
    teamId: string;
    projectId: string | null;
    text: string;
  },
) => db.insert(searchIndex).values(entry);

export const removeFromSearch = (db: Db, refId: string) =>
  db.delete(searchIndex).where(rowsFor(refId));

const moveInSearch = (db: Db, refId: string, projectId: string) =>
  db.update(searchIndex).set({ projectId }).where(rowsFor(refId));

/** A task's comments and files, which are indexed under the task's project. */
async function taskChildIds(db: Db, teamId: string, taskId: string) {
  const [commentRows, fileRows] = await Promise.all([
    db
      .select({ id: comments.id })
      .from(comments)
      .where(and(eq(comments.taskId, taskId), eq(comments.teamId, teamId))),
    db
      .select({ id: attachments.id })
      .from(attachments)
      .where(and(eq(attachments.taskId, taskId), eq(attachments.teamId, teamId))),
  ]);
  return [...commentRows, ...fileRows].map((row) => row.id);
}

/** Statements for when a task moves project: its comments and files go with it. */
export async function moveTaskChildren(db: Db, teamId: string, taskId: string, projectId: string) {
  const ids = await taskChildIds(db, teamId, taskId);
  return ids.map((id) => moveInSearch(db, id, projectId));
}

/**
 * Statements for when a task moves project: its decisions (step 3.04) go with it, in the table and in search. An archived
 * task's decisions stay: a decision is a record of the team, not part of the task.
 */
export async function moveTaskDecisions(db: Db, teamId: string, taskId: string, projectId: string) {
  const rows = await db
    .select({ id: decisions.id })
    .from(decisions)
    .where(and(eq(decisions.taskId, taskId), eq(decisions.teamId, teamId)));
  if (rows.length === 0) return [];
  return [
    db
      .update(decisions)
      .set({ projectId })
      .where(and(eq(decisions.taskId, taskId), eq(decisions.teamId, teamId))),
    ...rows.map((row) => moveInSearch(db, row.id, projectId)),
  ];
}

/** Statements for when a task is archived: it leaves search, with its comments and files. */
export async function removeTaskChildren(db: Db, teamId: string, taskId: string) {
  const ids = await taskChildIds(db, teamId, taskId);
  return ids.map((id) => removeFromSearch(db, id));
}

export const taskSearchText = (task: { title: string; details: string | null }) =>
  [task.title, task.details].filter(Boolean).join(" ");

export const promptSearchText = (prompt: { title: string; tag: string | null; body: string }) =>
  [prompt.title, prompt.tag, prompt.body].filter(Boolean).join(" ");

export const guideSearchText = (guide: { title: string; body: string }) =>
  [guide.title, guide.body].filter(Boolean).join(" ");

/** Statements that put a guide in search as it now reads: the old row goes, the new one comes in. */
export const replaceGuideInSearch = (
  db: Db,
  guide: { id: string; teamId: string; projectId: string | null; title: string; body: string },
) =>
  [
    removeFromSearch(db, guide.id),
    addToSearch(db, {
      kind: "guide",
      refId: guide.id,
      teamId: guide.teamId,
      projectId: guide.projectId,
      text: guideSearchText(guide),
    }),
  ] as const;

export const checkinSearchText = (checkin: {
  done: string | null;
  blocked: string | null;
  next: string | null;
}) => [checkin.done, checkin.blocked, checkin.next].filter(Boolean).join(" · ");
