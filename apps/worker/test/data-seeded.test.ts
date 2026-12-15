import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { runPurgeJobs } from "../src/data/deletion";
import { createExport, runExportPiece, zipKey } from "../src/data/export";
import { schemaTeamTables, tableName, TEAM_TABLES } from "../src/data/tables";
import { buildSeed, SEED_OWNER_EMAIL } from "../src/db/seed";
import { deletedTeams, members, teams, users } from "../src/db/schema";
import { db, makeTeam, userFor } from "./helpers";
import { entryJson, readZip } from "./zip-reader";

// Step 5.06's "Done when", on the seeded sample team, which has rows in most tables: the export holds every table
// with a team_id (read from the schema), and once the 30 days are over deletion leaves nothing behind.

async function seededTeam() {
  await env.DB.batch(buildSeed(Date.now()).map((statement) => env.DB.prepare(statement)));
  const [owner] = await db().select().from(members).where(eq(members.email, SEED_OWNER_EMAIL));
  if (!owner) throw new Error("The seed has changed");
  return { teamId: owner.teamId, ownerId: owner.id };
}

async function rowsOf(table: string, where: string, teamId: string) {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM "${table}" WHERE ${where}`)
    .bind(teamId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe("on the seeded team", () => {
  it("exports every row of every team table, then deletion removes them all", async () => {
    const { teamId, ownerId } = await seededTeam();
    const filesKey = `team/${teamId}/task/seeded/file`;
    await env.FILES.put(filesKey, "bytes");

    const created = await createExport(env, teamId, ownerId, "team", Date.now());
    let result = "more";
    for (let i = 0; i < 500 && result === "more"; i += 1) {
      result = await runExportPiece(env, created.id, Date.now(), 64 * 1024);
    }
    expect(result).toBe("ready");
    const object = await env.FILES.get(zipKey(teamId, created.id));
    const entries = readZip(new Uint8Array(await (object as R2ObjectBody).arrayBuffer()));

    let tablesWithRows = 0;
    for (const def of TEAM_TABLES) {
      const name = tableName(def.table);
      const filter =
        def.team === "none"
          ? "team_id = ?1 AND 0"
          : def.team && def.team !== "all"
            ? `team_id = ?1 AND (${def.team})`
            : "team_id = ?1";
      const expected = await rowsOf(name, filter, teamId);
      if (expected > 0) tablesWithRows += 1;
      expect(entryJson(entries, `data/${name}.json`), name).toHaveLength(expected);
    }
    // The seed reaches a good share of the tables, so this is more than a test of empty files.
    expect(tablesWithRows).toBeGreaterThan(15);

    // Another team, and one of the seeded people who also belongs to it, must come through untouched.
    const other = await makeTeam("Bystanders");
    const [asha] = await db().select().from(members).where(eq(members.name, "Asha Rao"));
    const { userId: ashaUser } = await userFor(asha?.id ?? "");
    await db().update(members).set({ userId: ashaUser }).where(eq(members.id, other.internId));
    const { userId: ownerUser } = await userFor(ownerId);

    const requestedAt = Date.now() - 31 * 24 * 60 * 60 * 1000;
    await db()
      .update(teams)
      .set({
        deletionRequestedAt: requestedAt,
        deletionDueAt: requestedAt + 30 * 24 * 60 * 60 * 1000,
      })
      .where(eq(teams.id, teamId));
    for (let i = 0; i < 200; i += 1) {
      await runPurgeJobs(env, Date.now());
      const [row] = await db().select().from(deletedTeams).where(eq(deletedTeams.id, teamId));
      if (row?.status === "done") break;
    }

    const [record] = await db().select().from(deletedTeams).where(eq(deletedTeams.id, teamId));
    expect(record?.status).toBe("done");
    expect(record?.rowsRemoved).toBeGreaterThan(50);
    expect(record?.filesRemoved).toBeGreaterThan(1);
    expect(JSON.stringify(record)).not.toContain("Kovaan");

    for (const table of schemaTeamTables()) {
      expect(await rowsOf(tableName(table), "team_id = ?1", teamId), tableName(table)).toBe(0);
    }
    expect(await rowsOf("search_index", "team_id = ?1", teamId)).toBe(0);
    expect(await rowsOf("cron_runs", "name LIKE 'team:' || ?1 || ':%'", teamId)).toBe(0);
    expect(await db().select().from(teams).where(eq(teams.id, teamId))).toEqual([]);
    expect((await env.FILES.list({ prefix: `team/${teamId}/` })).objects).toEqual([]);
    expect((await env.FILES.list({ prefix: `exports/${teamId}/` })).objects).toEqual([]);
    // The owner had no other team, so their account went; Asha's stays for the team she's still on.
    expect(await db().select().from(users).where(eq(users.id, ownerUser))).toEqual([]);
    expect(await db().select().from(users).where(eq(users.id, ashaUser))).toHaveLength(1);
    expect(await db().select().from(teams).where(eq(teams.id, other.teamId))).toHaveLength(1);
    expect(await rowsOf("members", "team_id = ?1", other.teamId)).toBe(3);
  });
});
