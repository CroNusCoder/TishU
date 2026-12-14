import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import migration from "../migrations/0004_search_index.sql?raw";
import guideMigration from "../migrations/0016_search_guides.sql?raw";
import decisionMigration from "../migrations/0026_thin_switch.sql?raw";
import {
  backupTarget,
  extrasToBackUp,
  LIST_EXTRAS_SQL,
  LIST_TABLES_SQL,
  type SchemaRow,
  tablesMissingFromExport,
  tablesToBackUp,
} from "../scripts/lib/backup";
import { isAllowedTarget, readDevVar, type Sample, summarise } from "../scripts/lib/load";
import { SEARCH_BACKFILL, SEARCH_INDEX_TABLE } from "../src/db/search-backfill";
import { as, makeTeam } from "./helpers";

describe("which tables a backup holds", () => {
  it("leaves out the search index and everything FTS5 keeps for it, from the real schema", async () => {
    const { results } = await env.DB.prepare(LIST_TABLES_SQL).all<SchemaRow>();
    const tables = tablesToBackUp(results);
    expect(tables).toContain("members");
    expect(tables).toContain("tasks");
    expect(tables.filter((name) => name.startsWith("search_index"))).toEqual([]);
    expect(results.map((row) => row.name)).toContain("search_index_docsize");
  });

  it("picks up a table added later without being told", () => {
    const rows = [
      { name: "brand_new", sql: "CREATE TABLE brand_new (id TEXT)" },
      { name: "search_index_notes", sql: "CREATE TABLE search_index_notes (id TEXT)" },
      { name: "sqlite_sequence", sql: "CREATE TABLE sqlite_sequence(name,seq)" },
      { name: "_cf_METADATA", sql: "CREATE TABLE _cf_METADATA (key INTEGER)" },
    ];
    expect(tablesToBackUp(rows)).toEqual(["brand_new", "search_index_notes"]);
  });

  it("keeps every index and trigger on those tables, as the export itself drops them", async () => {
    const { results: tableRows } = await env.DB.prepare(LIST_TABLES_SQL).all<SchemaRow>();
    const { results } = await env.DB.prepare(LIST_EXTRAS_SQL).all<{
      tableName: string;
      sql: string;
    }>();
    const extras = extrasToBackUp(results, tablesToBackUp(tableRows));
    expect(extras).toContain("CREATE UNIQUE INDEX");
    expect(extras).not.toContain("search_index");
    expect(extras.split("\n").every((line) => line.endsWith(";"))).toBe(true);

    expect(
      extrasToBackUp(
        [
          { tableName: "tasks", sql: "CREATE INDEX a ON tasks (id)" },
          { tableName: "gone", sql: "CREATE INDEX b ON gone (id)" },
        ],
        ["tasks"],
      ),
    ).toBe("CREATE INDEX a ON tasks (id);");
  });

  it("notices a table missing from an export, however D1 quoted the others", () => {
    const sql = `PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE IF NOT EXISTS "d1_migrations"(id INTEGER);
CREATE TABLE IF NOT EXISTS \`tasks\` (id TEXT);
CREATE TABLE teams (id TEXT);
CREATE TABLE IF NOT EXISTS tasks_extra (id TEXT);`;
    expect(tablesMissingFromExport(sql, ["d1_migrations", "tasks", "teams"])).toEqual([]);
    expect(tablesMissingFromExport(sql, ["tasks", "task"])).toEqual(["task"]);
  });

  it("only backs up an environment it was named", () => {
    expect(backupTarget("production").flags).toEqual(["--env", "production", "--remote"]);
    expect(backupTarget("local").flags).toEqual(["--local"]);
    expect(() => backupTarget(undefined)).toThrow();
    expect(() => backupTarget("prod")).toThrow();
  });
});

describe("rebuilding search after a restore", () => {
  const collapse = (sql: string) => sql.replace(/\s+/g, " ").trim();

  it("makes the same index as the migrations", () => {
    expect(migration).toContain(SEARCH_INDEX_TABLE);
    const migrations = collapse(`${migration} ${guideMigration} ${decisionMigration}`);
    for (const statement of SEARCH_BACKFILL) {
      expect(migrations).toContain(collapse(statement));
    }
  });

  it("finds what was saved before the index was dropped", async () => {
    const team = await makeTeam();
    await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Quokka survey" },
    });
    const search = async () => {
      const res = await as(team.adminId, "/api/search?q=quokka");
      return JSON.stringify(await res.json());
    };
    expect(await search()).toContain("Quokka survey");

    await env.DB.prepare("DROP TABLE search_index").run();
    await env.DB.prepare(SEARCH_INDEX_TABLE).run();
    for (const statement of SEARCH_BACKFILL) await env.DB.prepare(statement).run();

    expect(await search()).toContain("Quokka survey");
  });
});

describe("the load test's guard rails", () => {
  it("will only run against staging or this machine", () => {
    expect(isAllowedTarget("https://tishu-staging.example.workers.dev")).toBe(true);
    expect(isAllowedTarget("http://localhost:8787")).toBe(true);
    expect(isAllowedTarget("https://tishu-production.example.workers.dev")).toBe(false);
    expect(isAllowedTarget("https://tishu-staging.example.com")).toBe(false);
    expect(isAllowedTarget("https://example.com/tishu-staging.")).toBe(false);
  });

  it("reports the slowest endpoint first and counts failures", () => {
    const samples: Sample[] = [
      { label: "fast", status: 200, ms: 10 },
      { label: "slow", status: 200, ms: 100 },
      { label: "slow", status: 500, ms: 300 },
      { label: "slow", status: 0, ms: 200 },
    ];
    expect(summarise(samples)).toEqual([
      { label: "slow", count: 3, failures: 2, p50: 200, p95: 300, max: 300 },
      { label: "fast", count: 1, failures: 0, p50: 10, p95: 10, max: 10 },
    ]);
  });

  it("reads a value from .dev.vars", () => {
    const text = 'CODE_PEPPER=abc\r\nLOAD_TEAM_CODE="T-1"\nLOAD_ADMIN_CODE=A-2\n';
    expect(readDevVar(text, "LOAD_TEAM_CODE")).toBe("T-1");
    expect(readDevVar(text, "LOAD_ADMIN_CODE")).toBe("A-2");
    expect(readDevVar(text, "MISSING")).toBeUndefined();
  });
});
