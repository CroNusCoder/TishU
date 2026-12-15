import {
  type Actor,
  addDays,
  can,
  healthReasonSchema,
  MAP_HISTORY_DAYS,
  type MapHistoryResponse,
  type OwnSnapshot,
  rollUpHistory,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { mapSnapshots } from "../db/schema";
import { loadTreeData, ownSnapshots, visibleRows } from "./tree";

/**
 * Step 3.07: the map's history. Once a team day, the first cron run after midnight on the team's clock stores how each
 * project stood as the day before ended: its own counts and health, as the live map would have worked them out then.
 */

/** Rows written per run. A team with more projects carries on in the next run, 5 minutes later. */
export const SNAPSHOT_ROWS_PER_RUN = 400;
/** Old rows deleted per run, so the first prune after a long gap can't run past the CPU limit. */
export const PRUNE_ROWS_PER_RUN = 1000;
// D1 binds at most 100 values per statement; a row is 8.
const ROWS_PER_INSERT = 12;

type Team = { id: string; timezone: string };

/** The day a run at `now` records: the team day that has just ended. */
export const snapshotDay = (team: Team, now: number) => addDays(zonedDay(now, team.timezone), -1);

/**
 * Writes the day's snapshot for one team and prunes rows over 180 days old. A repeated run writes nothing twice: rows
 * already stored for the day are skipped. Returns whether the team's snapshot is finished for the day.
 */
export async function snapshotMap(db: Db, team: Team, now: number) {
  const day = snapshotDay(team, now);
  // Projects made after the day ended weren't there that day.
  const dayEnd = zonedDaySpan(day, team.timezone).end;
  const [data, existing] = await Promise.all([
    loadTreeData(db, team.id, team.timezone, now, { countAllDone: true }),
    db.all<{ project_id: string }>(sql`
      SELECT project_id FROM map_snapshots WHERE team_id = ${team.id} AND day = ${day}`),
  ]);
  const stored = new Set(existing.map((row) => row.project_id));
  const existed = new Set(
    data.projects.filter((project) => project.created_at < dayEnd).map((project) => project.id),
  );
  const missing = ownSnapshots(data).filter(
    (snap) => existed.has(snap.projectId) && !stored.has(snap.projectId),
  );
  const batch = missing.slice(0, SNAPSHOT_ROWS_PER_RUN);
  const statements = [];
  for (let at = 0; at < batch.length; at += ROWS_PER_INSERT) {
    statements.push(
      db
        .insert(mapSnapshots)
        .values(
          batch.slice(at, at + ROWS_PER_INSERT).map((snap) => ({
            teamId: team.id,
            day,
            projectId: snap.projectId,
            open: snap.open,
            overdue: snap.overdue,
            done: snap.done,
            health: snap.level,
            reason: snap.reason,
          })),
        )
        .onConflictDoNothing(),
    );
  }
  const keepFrom = addDays(zonedDay(now, team.timezone), -MAP_HISTORY_DAYS);
  const prune = db.run(sql`
    DELETE FROM map_snapshots WHERE rowid IN (
      SELECT rowid FROM map_snapshots WHERE team_id = ${team.id} AND day < ${keepFrom}
      LIMIT ${PRUNE_ROWS_PER_RUN})`);
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
  const pruned = (await prune).meta.changes;
  return missing.length <= SNAPSHOT_ROWS_PER_RUN && pruned < PRUNE_ROWS_PER_RUN;
}

type HistoryRow = {
  project_id: string;
  open: number;
  overdue: number;
  done: number;
  health: OwnSnapshot["level"];
  reason: string;
};

const NOTHING: OwnSnapshot["reason"] = { kind: "nothing_open" };

/**
 * One past day of the map for this member: today's tree (as `/api/projects/tree` shows it to them) with that day's
 * numbers. Three reads: the projects, the day's snapshots, and the first and last days stored.
 */
export async function loadMapHistory(
  db: Db,
  teamId: string,
  day: string,
  allowedIds: Set<string>,
  actor: Actor,
): Promise<MapHistoryResponse> {
  const [projects, rows, [range]] = await Promise.all([
    db.all<{ id: string; parent_id: string | null; name: string }>(sql`
      SELECT id, parent_id, name FROM projects
      WHERE team_id = ${teamId} AND archived_at IS NULL
      ORDER BY sort, name`),
    db.all<HistoryRow>(sql`
      SELECT project_id, open, overdue, done, health, reason FROM map_snapshots
      WHERE team_id = ${teamId} AND day = ${day}`),
    // Two subqueries, so each is one step down the primary key instead of a walk over every stored day.
    db.all<{ oldest: string | null; newest: string | null }>(sql`
      SELECT
        (SELECT MIN(day) FROM map_snapshots WHERE team_id = ${teamId}) AS oldest,
        (SELECT MAX(day) FROM map_snapshots WHERE team_id = ${teamId}) AS newest`),
  ]);
  const own = new Map<string, OwnSnapshot>(
    rows.map((row) => {
      const reason = healthReasonSchema.safeParse(parseJson(row.reason));
      return [
        row.project_id,
        {
          open: row.open,
          overdue: row.overdue,
          done: row.done,
          level: reason.success ? row.health : "grey",
          reason: reason.success ? reason.data : NOTHING,
        },
      ];
    }),
  );
  const seesAll = can(actor, "see_whole_map");
  const visible = visibleRows(projects, allowedIds, actor);
  const nodes = rollUpHistory(
    visible.map((row) => ({ id: row.id, parentId: row.parent_id, name: row.name })),
    own,
    (id) => seesAll || allowedIds.has(id),
  );
  return {
    day,
    oldestDay: range?.oldest ?? null,
    newestDay: range?.newest ?? null,
    taken: rows.length > 0,
    nodes,
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
