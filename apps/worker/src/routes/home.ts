import { dueBucketIn, HANDED_IN_STATUSES, type HomeResponse, homeWeekEnd } from "@tishu/shared";
import { and, eq, isNotNull, lte, notInArray } from "drizzle-orm";
import { Hono } from "hono";
import { getDb } from "../db/client";
import { tasks } from "../db/schema";
import { streaksFor } from "../lib/streaks";
import { selectTaskSummaries } from "../lib/task-summaries";
import type { AppEnv } from "../types";

export const home = new Hono<AppEnv>();

home.get("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const now = Date.now();
  // Days are the team's own (step 1.10), so a task due 23:30 team time is "today" wherever UTC is.
  const lastDay = homeWeekEnd(now, team.timezone);

  const rows = await selectTaskSummaries(getDb(c.env), {
    teamId: team.id,
    projectIds: await allowedProjectIds(),
    where: and(
      eq(tasks.assigneeId, member.id),
      notInArray(tasks.status, [...HANDED_IN_STATUSES]),
      isNotNull(tasks.dueAt),
      lte(tasks.dueAt, lastDay),
    ),
  });
  // Handed in and waiting on this member as the named reviewer (step 1.13). A separate query: folded into the one
  // above with OR, SQLite stops using either index and reads every task in the team.
  const toReview = await selectTaskSummaries(getDb(c.env), {
    teamId: team.id,
    projectIds: await allowedProjectIds(),
    where: and(eq(tasks.reviewerId, member.id), eq(tasks.status, "submitted")),
  });

  // Step 3.05: your own streak, on your own Home.
  const streak = (await streaksFor(getDb(c.env), team, [member], now)).get(member.id) ?? null;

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
