import { TEAM_DELETION_GRACE_MS } from "@tishu/shared";
import { and, eq, isNotNull, lte, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { dataExports, deletedTeams, members, sessions, teams } from "../db/schema";
import { log } from "../lib/log";
import { dropExportFiles } from "./export";
import { deletionOrder, selfReferences, tableName } from "./tables";

/**
 * Step 5.06: deleting a team. The owner asks; for 30 days nothing is removed and the owner can undo it, while
 * everyone else is kept out. Then the cron removes the team a piece at a time: its files in R2, then every row in
 * every team table (rows that point at others first, so no foreign key is ever left dangling), its search entries and
 * job records, the team row, and the accounts of people who belonged to no other team. `deleted_teams` keeps only
 * the team's id, the dates and how many rows and files went: nothing anyone wrote.
 */

type Env = { DB: D1Database; FILES: R2Bucket };

export const PURGE_ROWS = 500;
const PURGE_OPS = 15;

export function deletionDue(requestedAt: number) {
  return requestedAt + TEAM_DELETION_GRACE_MS;
}

/** Whether billing still charges: a team can't be deleted until its subscription is cancelled. */
export const billingRunning = (status: string | null) =>
  status === "active" || status === "trialing" || status === "past_due";

type PurgeState = {
  phase: "exports" | "files" | "rows" | "extras" | "team" | "accounts" | "done";
  prefix: number;
  table: number;
  /** Accounts of the team's members, taken before the members go, for the accounts phase. */
  users: string[];
};

const PREFIXES = (teamId: string) => [`team/${teamId}/`, `exports/${teamId}/`];

/** Starts removing every team whose 30 days have passed, and moves each one already started on by one piece. */
export async function runPurgeJobs(env: Env, now: number) {
  const db = getDb(env);
  const due = await db
    .select({ id: teams.id, requestedAt: teams.deletionRequestedAt })
    .from(teams)
    .where(
      and(
        isNotNull(teams.deletionDueAt),
        lte(teams.deletionDueAt, now),
        sql`NOT EXISTS (SELECT 1 FROM deleted_teams d WHERE d.id = ${teams.id})`,
      ),
    )
    .limit(5);
  for (const team of due) {
    const users = await db
      .select({ userId: members.userId })
      .from(members)
      .where(and(eq(members.teamId, team.id), isNotNull(members.userId)));
    const state: PurgeState = {
      phase: "exports",
      prefix: 0,
      table: 0,
      users: [...new Set(users.flatMap((row) => (row.userId ? [row.userId] : [])))],
    };
    // From here the team is out of reach: its due date has passed, so undo no longer works and every request to it is
    // refused (see `deletionGuard`). The sessions go now so nobody is left half signed in.
    await db.batch([
      db
        .insert(deletedTeams)
        .values({
          id: team.id,
          requestedAt: team.requestedAt ?? now,
          startedAt: now,
          status: "purging",
          state,
        })
        .onConflictDoNothing(),
      db.delete(sessions).where(eq(sessions.teamId, team.id)),
    ]);
    log.info("Team removal started", { teamId: team.id });
  }
  const [next] = await db
    .select({ id: deletedTeams.id })
    .from(deletedTeams)
    .where(eq(deletedTeams.status, "purging"))
    .limit(1);
  if (next) await purgePiece(env, next.id, now);
}

/** Whether a team is being removed now (its 30 days are over). */
export async function isPurging(env: Env, teamId: string) {
  const [row] = await getDb(env)
    .select({ status: deletedTeams.status })
    .from(deletedTeams)
    .where(eq(deletedTeams.id, teamId));
  return row?.status === "purging";
}

/** One piece of removing a team. Returns true once the team is gone. */
export async function purgePiece(env: Env, teamId: string, now: number) {
  const db = getDb(env);
  const [row] = await db.select().from(deletedTeams).where(eq(deletedTeams.id, teamId));
  if (!row || row.status !== "purging") return true;
  const state = structuredClone(row.state) as PurgeState;
  let rows = 0;
  let files = 0;
  let ops = 0;
  const tables = deletionOrder();

  while (ops < PURGE_OPS && state.phase !== "done") {
    if (state.phase === "exports") {
      const open = await db
        .select({ id: dataExports.id, teamId: dataExports.teamId, uploadId: dataExports.uploadId })
        .from(dataExports)
        .where(and(eq(dataExports.teamId, teamId), isNotNull(dataExports.uploadId)))
        .limit(5);
      ops += 1;
      for (const upload of open) {
        await dropExportFiles(env, upload);
        await db.update(dataExports).set({ uploadId: null }).where(eq(dataExports.id, upload.id));
        ops += 2;
      }
      if (open.length === 0) state.phase = "files";
      continue;
    }

    if (state.phase === "files") {
      const prefix = PREFIXES(teamId)[state.prefix];
      if (prefix === undefined) {
        state.phase = "rows";
        continue;
      }
      const listed = await env.FILES.list({ prefix, limit: 1000 });
      ops += 1;
      if (listed.objects.length > 0) {
        await env.FILES.delete(listed.objects.map((object) => object.key));
        files += listed.objects.length;
        ops += 1;
      }
      if (!listed.truncated && listed.objects.length < 1000) state.prefix += 1;
      continue;
    }

    if (state.phase === "rows") {
      const table = tables[state.table];
      if (!table) {
        state.phase = "extras";
        continue;
      }
      const name = tableName(table);
      for (const column of selfReferences(table)) {
        await env.DB.prepare(
          `UPDATE "${name}" SET "${column}" = NULL WHERE team_id = ?1 AND "${column}" IS NOT NULL`,
        )
          .bind(teamId)
          .run();
        ops += 1;
      }
      const result = await env.DB.prepare(
        `DELETE FROM "${name}" WHERE rowid IN (SELECT rowid FROM "${name}" WHERE team_id = ?1 LIMIT ${PURGE_ROWS})`,
      )
        .bind(teamId)
        .run();
      ops += 1;
      rows += result.meta.changes;
      if (result.meta.changes < PURGE_ROWS) state.table += 1;
      continue;
    }

    if (state.phase === "extras") {
      const search = await env.DB.prepare(
        `DELETE FROM search_index WHERE rowid IN (SELECT rowid FROM search_index WHERE team_id = ?1 LIMIT ${PURGE_ROWS})`,
      )
        .bind(teamId)
        .run();
      ops += 1;
      rows += search.meta.changes;
      if (search.meta.changes < PURGE_ROWS) {
        const runs = await env.DB.prepare("DELETE FROM cron_runs WHERE name LIKE ?1")
          .bind(`team:${teamId}:%`)
          .run();
        rows += runs.meta.changes;
        ops += 1;
        state.phase = "team";
      }
      continue;
    }

    if (state.phase === "team") {
      const result = await env.DB.prepare("DELETE FROM teams WHERE id = ?1").bind(teamId).run();
      rows += result.meta.changes;
      ops += 1;
      state.phase = "accounts";
      continue;
    }

    if (state.phase === "accounts") {
      // Accounts that now belong to no team: their sign-in methods go with them (cascade).
      for (const userId of state.users.splice(0, 10)) {
        const result = await env.DB.prepare(
          "DELETE FROM users WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM members WHERE user_id = ?1)",
        )
          .bind(userId)
          .run();
        rows += result.meta.changes;
        ops += 1;
      }
      if (state.users.length === 0) state.phase = "done";
    }
  }

  const done = state.phase === "done";
  await db
    .update(deletedTeams)
    .set({
      state,
      status: done ? "done" : "purging",
      finishedAt: done ? now : null,
      rowsRemoved: sql`${deletedTeams.rowsRemoved} + ${rows}`,
      filesRemoved: sql`${deletedTeams.filesRemoved} + ${files}`,
    })
    .where(eq(deletedTeams.id, teamId));
  if (done) log.info("Team removed", { teamId });
  return done;
}
