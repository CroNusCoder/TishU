import { dueBucketIn, type HomeResponse, homeWeekEnd } from "@tishu/shared";
import { and, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { Hono } from "hono";
import { getDb } from "../db/client";
import { tasks } from "../db/schema";
import { WITH_ASSIGNEE } from "../lib/open-tasks";
import { streaksFor } from "../lib/streaks";
import { selectTaskRows, summarizeTasks } from "../lib/task-summaries";
import type { AppEnv } from "../types";

export const home = new Hono<AppEnv>();

home.get("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const now = Date.now();
  // Days are the team's own (step 1.10), so a task due 23:30 team time is "today" wherever UTC is.
  const lastDay = homeWeekEnd(now, team.timezone);

  const db = getDb(c.env);
  const projectIds = await allowedProjectIds();
  // Both narrow by this member, so the project is checked on each row rather than searched by (step 5.09).
  const [mine, waiting] = await Promise.all([
    selectTaskRows(db, {
      teamId: team.id,
      projectIds,
      checkProject: true,
      where: and(
        eq(tasks.assigneeId, member.id),
        // Named statuses, not "not handed in", so SQLite seeks on the status (step 5.09).
        inArray(tasks.status, WITH_ASSIGNEE),
        isNotNull(tasks.dueAt),
        lte(tasks.dueAt, lastDay),
      ),
    }),
    // Handed in and waiting on this member as the named reviewer (step 1.13). A separate query: folded into the one
    // above with OR, SQLite stops using either index and reads every task in the team.
    selectTaskRows(db, {
      teamId: team.id,
      projectIds,
      checkProject: true,
      where: and(eq(tasks.reviewerId, member.id), eq(tasks.status, "submitted")),
    }),
  ]);
  // One lookup of projects and people for both lists.
  const mineIds = new Set(mine.map((row) => row.id));
  const waitingIds = new Set(waiting.map((row) => row.id));
  const both = [...mine, ...waiting.filter((row) => !mineIds.has(row.id))];
  const summaries = await summarizeTasks(db, team.id, both, team.taskPrefix);
  const rows = summaries.filter((row) => mineIds.has(row.id));
  const toReview = summaries.filter((row) => waitingIds.has(row.id));

  // Step 3.05: your own streak, on your own Home.
  const streak = (await streaksFor(db, team, [member], now)).get(member.id) ?? null;

  const body: HomeResponse = { toReview, overdue: [], today: [], week: [], streak };
  // One person's tasks for a week, so a short list: cheaper sorted here than in SQL.
  rows.sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.id.localeCompare(b.id));
  for (const row of rows) {
    // The query only returns tasks with a deadline no later than the end of the week.
    const bucket = row.dueAt === null ? "later" : dueBucketIn(row.dueAt, now, team.timezone);
    if (bucket !== "later") body[bucket].push(row);
  }
  return c.json(body);
});
