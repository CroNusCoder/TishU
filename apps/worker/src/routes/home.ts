import { addIstDays, endOfIstDay, type HomeResponse, dueBucket, istDay } from "@tishu/shared";
import { and, eq, isNotNull, lte, ne } from "drizzle-orm";
import { Hono } from "hono";
import { getDb } from "../db/client";
import { tasks } from "../db/schema";
import { selectTaskSummaries } from "../lib/task-summaries";
import type { AppEnv } from "../types";

export const home = new Hono<AppEnv>();

home.get("/", async (c) => {
  const { member, team, allowedProjectIds } = c.var.auth;
  const now = Date.now();
  const lastDay = endOfIstDay(addIstDays(istDay(now), 7));

  const rows = await selectTaskSummaries(getDb(c.env), {
    teamId: team.id,
    projectIds: await allowedProjectIds(),
    where: and(
      eq(tasks.assigneeId, member.id),
      ne(tasks.status, "done"),
      isNotNull(tasks.dueAt),
      lte(tasks.dueAt, lastDay),
    ),
  });

  const body: HomeResponse = { overdue: [], today: [], week: [] };
  // One person's tasks for a week, so a short list: cheaper sorted here than in SQL.
  rows.sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.id.localeCompare(b.id));
  for (const row of rows) {
    // The query only returns tasks with a deadline no later than the end of the week.
    const bucket = row.dueAt === null ? "later" : dueBucket(row.dueAt, now);
    if (bucket !== "later") body[bucket].push(row);
  }
  return c.json(body);
});
