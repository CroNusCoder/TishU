import {
  likePattern,
  PALETTE_LIMIT,
  type PaletteResponse,
  paletteQuerySchema,
  searchTokens,
} from "@tishu/shared";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { inIds } from "../auth/access";
import { allowed } from "../auth/permissions";
import { takeAttempt, type ThrottleRule } from "../auth/throttle";
import { getDb } from "../db/client";
import { guides, members, projects, tasks } from "../db/schema";
import { readableOnly } from "../lib/guides";
import { apiError, parseQuery } from "../lib/http";
import { selectTaskSummaries } from "../lib/task-summaries";
import type { AppEnv } from "../types";
import { findByKey, ftsQuery } from "./search";

/**
 * Step 3.10: the command palette's lookup. A few tasks, projects, people and guides for what was typed, each under the
 * same team, project, archive and guide rules as their own screens. Typed letters never reach SQL as syntax: search
 * words are letters and numbers only, and names are matched with LIKE and escaped wildcards.
 */
export const palette = new Hono<AppEnv>();

// The palette asks as you type, after a short pause. Well above that, and per person like search.
const paletteRule = (memberId: string): ThrottleRule => ({
  key: `palette:member:${memberId}`,
  limit: 120,
  windowMs: 60 * 1000,
});

palette.get("/", async (c) => {
  const auth = c.var.auth;
  const { member, team } = auth;
  const { q } = parseQuery(c, paletteQuerySchema);
  const db = getDb(c.env);
  if (!(await takeAttempt(db, paletteRule(member.id), Date.now()))) {
    throw apiError(429, "too_many_searches");
  }

  const allowedIds = await auth.allowedProjectIds();
  const tokens = searchTokens(q);
  const like = likePattern(q);
  const seesTeamGuides = await allowed(auth, "see_team_library");
  // Guests see only what they're given, so not the team's list of people (fixed decision 7).
  const seesPeople = await allowed(auth, "see_availability");

  const hitsOf = async (kind: "task" | "guide", teamWide: boolean) =>
    tokens.length === 0
      ? []
      : (
          await db.all<{ ref_id: string }>(sql`
            SELECT ref_id FROM search_index
            WHERE search_index MATCH ${ftsQuery(tokens)}
              AND team_id = ${team.id}
              AND kind = ${kind}
              AND (${teamWide ? sql`project_id IS NULL` : sql`0`}
                OR project_id IN (SELECT value FROM json_each(${JSON.stringify(allowedIds)})))
            ORDER BY rank
            LIMIT ${PALETTE_LIMIT * 2}`)
        ).map((hit) => hit.ref_id);

  const [jump, taskIds, guideIds, projectRows, peopleRows] = await Promise.all([
    findByKey(db, team, allowedIds, q),
    hitsOf("task", false),
    hitsOf("guide", seesTeamGuides),
    db
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(
        and(
          eq(projects.teamId, team.id),
          isNull(projects.archivedAt),
          inIds(projects.id, allowedIds),
          sql`lower(${projects.name}) LIKE ${like} ESCAPE '\\'`,
        ),
      )
      .orderBy(asc(projects.name))
      .limit(PALETTE_LIMIT),
    seesPeople
      ? db
          .select({ id: members.id, name: members.name })
          .from(members)
          .where(
            and(
              eq(members.teamId, team.id),
              inArray(members.status, ["invited", "active"]),
              sql`lower(${members.name}) LIKE ${like} ESCAPE '\\'`,
            ),
          )
          .orderBy(asc(members.name))
          .limit(PALETTE_LIMIT)
      : [],
  ]);

  const [taskRows, guideRows] = await Promise.all([
    taskIds.length === 0
      ? []
      : selectTaskSummaries(db, {
          teamId: team.id,
          projectIds: allowedIds,
          where: inIds(tasks.id, taskIds),
        }),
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
            and(eq(guides.teamId, team.id), isNull(guides.archivedAt), inIds(guides.id, guideIds)),
          ),
  ]);
  const readable = await readableOnly(auth, guideRows);
  const order = <T extends { id: string }>(rows: T[], ids: string[]) =>
    [...rows].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)).slice(0, PALETTE_LIMIT);

  return c.json<PaletteResponse>({
    jump,
    tasks: order(
      taskRows.filter((t) => t.id !== jump?.id),
      taskIds,
    ).map(({ id, key, title, status, projectName }) => ({ id, key, title, status, projectName })),
    projects: projectRows,
    people: peopleRows,
    guides: order(readable, guideIds).map(({ id, title, projectName }) => ({
      id,
      title,
      projectName,
    })),
  });
});
