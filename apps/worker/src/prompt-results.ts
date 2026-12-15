import { median, type PromptResults, TOO_FEW_TO_JUDGE } from "@tishu/shared";
import { sql } from "drizzle-orm";
import type { Db } from "./db/client";

/**
 * Review results per prompt version (step 2.05), computed by query and never stored. Only tasks this member can open
 * count, so the numbers can't hint at projects they can't see. Pass `promptId` for one prompt's versions, or
 * `currentOnly` for each prompt's current version. One row per version comes back from D1, with the approved tasks'
 * review counts joined into a string, so the work here is a small parse and a median.
 */
export async function loadPromptResults(
  db: Db,
  teamId: string,
  allowedProjectIds: string[],
  which: { promptId: string } | { currentOnly: true },
) {
  const filter =
    "promptId" in which
      ? sql`v.prompt_id = ${which.promptId}`
      : sql`v.version = (SELECT p.current_version FROM prompts p WHERE p.id = v.prompt_id)`;
  const rows = await db.all<{
    version_id: string;
    prompt_id: string;
    used: number;
    approved: number;
    first_time: number;
    rounds: string | null;
  }>(sql`
    WITH used AS (
      SELECT t.id AS task_id, v.id AS version_id, v.prompt_id
      FROM tasks t JOIN prompt_versions v ON v.id = t.prompt_version_id AND v.team_id = t.team_id
      WHERE t.team_id = ${teamId} AND t.prompt_version_id IS NOT NULL AND t.archived_at IS NULL
        AND t.project_id IN (SELECT value FROM json_each(${JSON.stringify(allowedProjectIds)}))
        AND ${filter}
    ),
    per_task AS (
      SELECT u.version_id, u.prompt_id,
        (SELECT COUNT(*) FROM submissions s JOIN reviews r ON r.submission_id = s.id
          WHERE s.task_id = u.task_id AND s.team_id = ${teamId}) AS rounds,
        EXISTS (SELECT 1 FROM submissions s JOIN reviews r ON r.submission_id = s.id
          WHERE s.task_id = u.task_id AND s.team_id = ${teamId} AND r.decision = 'approved') AS approved,
        COALESCE((SELECT r.decision = 'approved' FROM submissions s JOIN reviews r ON r.submission_id = s.id
          WHERE s.task_id = u.task_id AND s.team_id = ${teamId} ORDER BY s.round LIMIT 1), 0) AS first_time
      FROM used u
    )
    SELECT version_id, prompt_id, COUNT(*) AS used, SUM(approved) AS approved, SUM(first_time) AS first_time,
      GROUP_CONCAT(CASE WHEN approved THEN rounds END) AS rounds
    FROM per_task GROUP BY version_id, prompt_id`);

  const results = new Map<string, PromptResults>();
  for (const row of rows) {
    const rounds = row.rounds ? row.rounds.split(",").map(Number) : [];
    results.set(row.version_id, {
      used: row.used,
      approved: row.approved,
      firstTime: row.first_time,
      medianRounds: median(rounds),
      tooFew: row.used < TOO_FEW_TO_JUDGE,
    });
  }
  return results;
}

export const NO_RESULTS: PromptResults = {
  used: 0,
  approved: 0,
  firstTime: 0,
  medianRounds: null,
  tooFew: true,
};
