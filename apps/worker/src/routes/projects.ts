import { idSchema } from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import { Hono } from "hono";
import { getDb } from "../db/client";
import { projects as projectsTable } from "../db/schema";
import { apiError } from "../lib/http";
import type { AppEnv } from "../types";

export const projects = new Hono<AppEnv>();

projects.get("/:id", async (c) => {
  const { team, allowedProjectIds } = c.var.auth;
  const id = idSchema.safeParse(c.req.param("id"));
  if (!id.success || !(await allowedProjectIds()).includes(id.data)) {
    throw apiError(404, "not_found");
  }
  const [project] = await getDb(c.env)
    .select({
      id: projectsTable.id,
      parentId: projectsTable.parentId,
      name: projectsTable.name,
      status: projectsTable.status,
    })
    .from(projectsTable)
    .where(
      and(
        eq(projectsTable.id, id.data),
        eq(projectsTable.teamId, team.id),
        isNull(projectsTable.archivedAt),
      ),
    );
  if (!project) throw apiError(404, "not_found");
  return c.json(project);
});
