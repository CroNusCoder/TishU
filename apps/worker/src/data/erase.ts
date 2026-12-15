import { FORMER_MEMBER_NAME } from "@tishu/shared";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { captureFiles, dataExports, members, teams } from "../db/schema";
import { dropExportFiles } from "./export";

/**
 * Step 5.06: removing someone's personal details from a team they have left, while the team keeps its work. Their row
 * stays, so tasks, comments and the history still point somewhere, but it reads "Former member" and holds no email,
 * account link, portfolio or preferences. Everything that was theirs alone goes: sign-ins, push addresses, their
 * inbox, private drafts and their files, private views, prompt answers, days away, connector grants, email records,
 * certificates and their own exports. Their account goes too if no other team uses it.
 */

type Env = { DB: D1Database; FILES: R2Bucket };

/** Tables whose rows for the member are theirs alone, and the column that names them. */
const OWN_ROWS: [table: string, column: string, extra?: string][] = [
  ["sessions", "member_id"],
  ["push_subscriptions", "member_id"],
  ["notifications", "member_id"],
  ["reminders", "member_id"],
  ["saved_views", "member_id", "shared = 0"],
  ["prompt_answers", "member_id"],
  ["unavailable_days", "member_id"],
  ["oauth_codes", "member_id"],
  ["connector_grants", "member_id"],
  ["email_log", "member_id"],
  ["certificates", "member_id"],
  // Their drafts' files go with the drafts (cascade); the R2 objects are removed first, below.
  ["captures", "member_id"],
];

export async function eraseMember(env: Env, teamId: string, memberId: string, now: number) {
  const db = getDb(env);
  const [member] = await db
    .select({ userId: members.userId })
    .from(members)
    .where(and(eq(members.id, memberId), eq(members.teamId, teamId)));
  if (!member) return;

  // Files first: once the rows are gone nothing would say where they were.
  const files = await db
    .select({ r2Key: captureFiles.r2Key, size: captureFiles.size })
    .from(captureFiles)
    .where(and(eq(captureFiles.teamId, teamId), eq(captureFiles.memberId, memberId)));
  for (let start = 0; start < files.length; start += 1000) {
    await env.FILES.delete(files.slice(start, start + 1000).map((file) => file.r2Key));
  }
  const freed = files.reduce((total, file) => total + file.size, 0);
  const exports = await db
    .select({ id: dataExports.id, teamId: dataExports.teamId, uploadId: dataExports.uploadId })
    .from(dataExports)
    .where(
      and(
        eq(dataExports.teamId, teamId),
        eq(dataExports.memberId, memberId),
        eq(dataExports.kind, "personal"),
      ),
    );
  for (const row of exports) await dropExportFiles(env, row);

  const statements = OWN_ROWS.map(([table, column, extra]) =>
    env.DB.prepare(
      `DELETE FROM "${table}" WHERE team_id = ?1 AND "${column}" = ?2${extra ? ` AND ${extra}` : ""}`,
    ).bind(teamId, memberId),
  );
  await env.DB.batch([
    ...statements,
    env.DB.prepare(
      "DELETE FROM data_exports WHERE team_id = ?1 AND member_id = ?2 AND kind = 'personal'",
    ).bind(teamId, memberId),
    env.DB.prepare(
      `UPDATE members SET name = ?3, email = NULL, user_id = NULL, quiet_hours = NULL, preferred_language = NULL,
        portfolio_handle = NULL, portfolio_on = 0, portfolio_indexable = 0, streak_anchor = NULL,
        late_record = NULL, erased_at = ?4
       WHERE team_id = ?1 AND id = ?2`,
    ).bind(teamId, memberId, FORMER_MEMBER_NAME, now),
  ]);
  await db
    .update(teams)
    .set({ storageBytes: sql`MAX(0, ${teams.storageBytes} - ${freed})`, changedAt: now })
    .where(eq(teams.id, teamId));
  if (member.userId) {
    // Their account, avatar and ways in, unless another team still has them.
    await env.DB.prepare(
      "DELETE FROM users WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM members WHERE user_id = ?1)",
    )
      .bind(member.userId)
      .run();
  }
}
