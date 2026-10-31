import { idSchema } from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { getDb } from "../db/client";
import { tasks as tasksTable } from "../db/schema";
import { apiError } from "../lib/http";
import type { AppEnv } from "../types";

export const tasks = new Hono<AppEnv>();

// The rest of the tasks API arrives in Step 10.
tasks.get("/:id", async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success) throw apiError(404, "not_found");
  const [task] = await getDb(c.env)
    .select()
    .from(tasksTable)
    .where(
      and(
        eq(tasksTable.id, id.data),
        eq(tasksTable.teamId, team.id),
        isNull(tasksTable.archivedAt),
      ),
    );
  // The same answer for "doesn't exist" and "not yours", so ids can't be probed.
  if (!task || !(await allowedProjectIds()).includes(task.projectId)) {
    throw apiError(404, "not_found");
  }
  return c.json(task);
});
