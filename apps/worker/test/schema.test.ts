import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { buildSeed } from "../src/db/seed";

const names = async (type: "table" | "index") => {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'",
  )
    .bind(type)
    .all<{ name: string }>();
  return results.map((r) => r.name);
};

const seed = async () => {
  const { statements } = await buildSeed(Date.now(), env.CODE_PEPPER);
  await env.DB.batch(statements.map((s) => env.DB.prepare(s)));
};

const TREE_QUERY = `
  WITH RECURSIVE tree(id, name, status, depth, path) AS (
    SELECT id, name, status, 0, name FROM projects WHERE parent_id IS NULL
    UNION ALL
    SELECT p.id, p.name, p.status, t.depth + 1, t.path || ' > ' || p.name
    FROM projects p JOIN tree t ON p.parent_id = t.id
  )
  SELECT path, status FROM tree ORDER BY path`;

describe("schema", () => {
  it("creates every table in tech-plan §5 except search_index", async () => {
    const tables = await names("table");
    for (const table of [
      "teams",
      "members",
      "member_codes",
      "sessions",
      "pairing_codes",
      "join_attempts",
      "projects",
      "project_access",
      "tasks",
      "checklist_items",
      "comments",
      "mentions",
      "attachments",
      "templates",
      "checkins",
      "prompts",
      "prompt_versions",
      "prompt_answers",
      "notifications",
      "push_subscriptions",
      "reminders",
      "audit_log",
      "cron_runs",
    ]) {
      expect(tables).toContain(table);
    }
    expect(tables).toContain("search_index");
  });

  it("has the indexes the build guide asks for, on the right columns", async () => {
    const expected: Record<string, string[]> = {
      tasks_assignee_due_idx: ["assignee_id", "due_at"],
      tasks_project_status_idx: ["project_id", "status"],
      notifications_member_read_idx: ["member_id", "read_at"],
      sessions_token_hash_idx: ["token_hash"],
      member_codes_code_hash_idx: ["code_hash"],
      reminders_fire_sent_idx: ["fire_at", "sent_at"],
    };
    expect(await names("index")).toEqual(expect.arrayContaining(Object.keys(expected)));
    for (const [index, columns] of Object.entries(expected)) {
      const { results } = await env.DB.prepare(
        "SELECT name FROM pragma_index_info(?) ORDER BY seqno",
      )
        .bind(index)
        .all<{ name: string }>();
      expect(results.map((r) => r.name)).toEqual(columns);
    }
  });

  it("gives every table a team except the two that are not team data", async () => {
    const withoutTeam: string[] = [];
    for (const table of await names("table")) {
      if (table === "teams" || table === "d1_migrations") continue;
      // FTS5's own storage behind search_index, which itself has a team_id.
      if (/^search_index_(data|idx|content|docsize|config)$/.test(table)) continue;
      const { results } = await env.DB.prepare("SELECT name FROM pragma_table_info(?)")
        .bind(table)
        .all<{ name: string }>();
      if (!results.some((c) => c.name === "team_id")) withoutTeam.push(table);
    }
    expect(withoutTeam.sort()).toEqual(["cron_runs", "join_attempts"]);
  });
});

describe("seed", () => {
  beforeEach(async () => {
    await seed();
  });

  it("creates the KovaanOS project tree", async () => {
    const { results } = await env.DB.prepare(TREE_QUERY).all<{ path: string; status: string }>();
    expect(results).toEqual([
      { path: "KovaanOS", status: "live" },
      { path: "KovaanOS > Contest portal", status: "live" },
      { path: "KovaanOS > Labs", status: "building" },
      { path: "KovaanOS > Labs > AI & Data Science Lab", status: "planned" },
      { path: "KovaanOS > Labs > Coding Lab", status: "live" },
      { path: "KovaanOS > Labs > Commerce & Finance Lab", status: "planned" },
      { path: "KovaanOS > Labs > Electronics Lab", status: "building" },
      { path: "KovaanOS > Labs > Language Lab", status: "building" },
      { path: "KovaanOS > Website & content", status: "building" },
    ]);
  });

  it("creates the admin, 3 interns and 5 tasks, and can run twice", async () => {
    await seed();
    const count = async (sql: string) =>
      (await env.DB.prepare(sql).first<{ n: number }>())?.n ?? -1;
    expect(await count("SELECT count(*) n FROM teams")).toBe(1);
    expect(await count("SELECT count(*) n FROM members WHERE role = 'admin'")).toBe(1);
    expect(await count("SELECT count(*) n FROM members WHERE role = 'intern'")).toBe(3);
    expect(await count("SELECT count(*) n FROM tasks")).toBe(5);
  });

  it("enforces one check-in per person per day", async () => {
    const member = await env.DB.prepare("SELECT id, team_id FROM members LIMIT 1").first<{
      id: string;
      team_id: string;
    }>();
    const project = await env.DB.prepare("SELECT id FROM projects LIMIT 1").first<{ id: string }>();
    const insert = (id: string) =>
      env.DB.prepare(
        "INSERT INTO checkins (id, team_id, member_id, project_id, day, created_at) VALUES (?, ?, ?, ?, '2026-11-01', 0)",
      )
        .bind(id, member?.team_id, member?.id, project?.id)
        .run();
    await insert("a");
    await expect(insert("b")).rejects.toThrow(/UNIQUE/);
  });

  it("can be re-run after people have added check-ins", async () => {
    const member = await env.DB.prepare("SELECT id, team_id FROM members LIMIT 1").first<{
      id: string;
      team_id: string;
    }>();
    const project = await env.DB.prepare("SELECT id FROM projects LIMIT 1").first<{ id: string }>();
    await env.DB.prepare(
      "INSERT INTO checkins (id, team_id, member_id, project_id, day, created_at) VALUES ('c', ?, ?, ?, '2026-11-02', 0)",
    )
      .bind(member?.team_id, member?.id, project?.id)
      .run();
    await seed();
    const checkin = await env.DB.prepare("SELECT id FROM checkins WHERE id = 'c'").first();
    expect(checkin).toBeNull();
  });

  it("enforces foreign keys", async () => {
    await expect(
      env.DB.prepare(
        "INSERT INTO members (id, team_id, name, role, created_at) VALUES ('x', 'no-such-team', 'X', 'intern', 0)",
      ).run(),
    ).rejects.toThrow(/FOREIGN KEY/);
  });
});
