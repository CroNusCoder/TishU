import { and, asc, eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { getDb } from "../db/client";
import { members, teams } from "../db/schema";
import { apiError } from "../lib/http";
import type { AppEnv } from "../types";

// TEMPORARY, removed in Step 07. Signs every request in as the seeded admin, or as the member named in
// `x-dev-member-id`. It refuses to run unless ENVIRONMENT is exactly "local".
export const devAuth = createMiddleware<AppEnv>(async (c, next) => {
  if (c.env.ENVIRONMENT !== "local") throw apiError(401, "unauthorized");

  const memberId = c.req.header("x-dev-member-id");
  const [row] = await getDb(c.env)
    .select({ member: members, team: teams })
    .from(members)
    .innerJoin(teams, eq(members.teamId, teams.id))
    .where(memberId ? eq(members.id, memberId) : and(eq(members.role, "admin")))
    .orderBy(asc(members.id))
    .limit(1);
  if (!row) throw apiError(401, "unauthorized");

  c.set("auth", { member: row.member, team: row.team });
  await next();
});
