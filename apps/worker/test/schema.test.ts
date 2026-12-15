import { env } from "cloudflare:workers";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import migration0005 from "../migrations/0005_teams_users_task_numbers.sql?raw";
import migration0006 from "../migrations/0006_roles_and_invites.sql?raw";
import migration0009 from "../migrations/0009_task_numbers.sql?raw";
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
  const statements = buildSeed(Date.now());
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
      "users",
      "members",
      "sessions",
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
      tasks_team_number_idx: ["team_id", "number"],
      projects_team_parent_idx: ["team_id", "parent_id"],
      users_google_sub_idx: ["google_sub"],
      // Step 5.03.
      sign_in_methods_subject_idx: ["provider", "subject"],
      sign_in_methods_user_idx: ["user_id"],
      sign_in_methods_email_idx: ["email"],
      email_codes_email_idx: ["email_hash", "created_at"],
      teams_slug_idx: ["slug"],
      notifications_member_read_idx: ["member_id", "read_at"],
      sessions_token_hash_idx: ["token_hash"],
      sessions_user_idx: ["user_id"],
      members_team_email_idx: ["team_id", "email"],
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

  it("makes the slug, Google id and task number indexes unique", async () => {
    const unique = async (table: string) => {
      const { results } = await env.DB.prepare(
        'SELECT name FROM pragma_index_list(?) WHERE "unique" = 1',
      )
        .bind(table)
        .all<{ name: string }>();
      return results.map((r) => r.name);
    };
    expect(await unique("teams")).toContain("teams_slug_idx");
    expect(await unique("users")).toContain("users_google_sub_idx");
    expect(await unique("tasks")).toContain("tasks_team_number_idx");
    expect(await unique("sign_in_methods")).toContain("sign_in_methods_subject_idx");
  });

  it("gives every table a team except the few that are not team data", async () => {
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
    // A user is a person, who can belong to several teams. An OAuth client (step 3.01) is an app such as Claude, which
    // any team may connect; a connector token belongs to a grant, and the grant has the team. A setup grant (step
    // 5.01) is for an account that has no team yet.
    expect(withoutTeam.sort()).toEqual([
      "connector_tokens",
      "cron_runs",
      // Step 5.06: the pieces of an export belong to the export, which has the team.
      "data_export_entries",
      "data_export_parts",
      // Step 5.06: the record that a team was removed outlives the team; its id is the old team id, with no content.
      "deleted_teams",
      // Step 5.03: a sign-in code is for an address, before anyone knows who or which team.
      "email_codes",
      // Step 5.02: kept by address hash, across teams; one bounce stops email to that address everywhere.
      "email_suppressions",
      "join_attempts",
      // Step 5.08: the monitor's counts and alert states, and the one status note. About the service, not a team.
      "monitor_alerts",
      "monitor_counts",
      "oauth_clients",
      // Step 5.07: the operator console's own sign-ins and its log, kept apart from every team's data. A line in the
      // log names the team it was about in subject_team_id, so it isn't exported or deleted with the team.
      "operator_audit",
      "operator_sessions",
      "setup_grants",
      // Step 5.03: the ways into an account, which belongs to a person, not a team.
      "sign_in_methods",
      "status_note",
      // Step 5.12: a trial pass is for a signed-in applicant, who may be on trial with more than one team.
      "trial_passes",
      "users",
      "waitlist",
    ]);
  });
});

describe("constraints", () => {
  const addTeam = async (overrides: Record<string, string | number> = {}) => {
    const row: Record<string, string | number> = {
      id: ulid(),
      name: "T",
      changed_at: 0,
      created_at: 0,
      ...overrides,
    };
    const columns = Object.keys(row);
    await env.DB.prepare(
      `INSERT INTO teams (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    )
      .bind(...Object.values(row))
      .run();
    return String(row.id);
  };
  const addTask = async (teamId: string, number: number | null) => {
    const projectId = ulid();
    const memberId = ulid();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO projects (id, team_id, name, created_at) VALUES (?, ?, 'P', 0)",
      ).bind(projectId, teamId),
      env.DB.prepare(
        "INSERT INTO members (id, team_id, name, role, created_at) VALUES (?, ?, 'M', 'admin', 0)",
      ).bind(memberId, teamId),
    ]);
    return env.DB.prepare(
      "INSERT INTO tasks (id, team_id, number, project_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'T', ?, 0, 0)",
    )
      .bind(ulid(), teamId, number, projectId, memberId)
      .run();
  };

  it("gives a new team the default timezone, empty settings and no task numbers used", async () => {
    const id = await addTeam();
    const team = await env.DB.prepare("SELECT timezone, settings, task_seq FROM teams WHERE id = ?")
      .bind(id)
      .first();
    expect(team).toEqual({ timezone: "Asia/Kolkata", settings: "{}", task_seq: 0 });
  });

  it("refuses a second team with the same slug", async () => {
    await addTeam({ slug: "same" });
    await expect(addTeam({ slug: "same" })).rejects.toThrow(/UNIQUE/);
  });

  it("numbers tasks once per team, and the same number in two teams is fine", async () => {
    const a = await addTeam();
    const b = await addTeam();
    await addTask(a, 1);
    await addTask(b, 1);
    await expect(addTask(a, 1)).rejects.toThrow(/UNIQUE/);
  });

  it("allows one Google id per user, and many users not yet signed in", async () => {
    const addUser = (googleSub: string | null) =>
      env.DB.prepare(
        "INSERT INTO users (id, google_sub, email, name, created_at) VALUES (?, ?, 'a@example.com', 'A', 0)",
      )
        .bind(ulid(), googleSub)
        .run();
    await addUser(null);
    await addUser(null);
    await addUser("google-1");
    await expect(addUser("google-1")).rejects.toThrow(/UNIQUE/);
  });

  it("unlinks a member, but keeps them, when their user is deleted", async () => {
    const teamId = await addTeam();
    const userId = ulid();
    const memberId = ulid();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO users (id, email, name, created_at) VALUES (?, 'a@example.com', 'A', 0)",
      ).bind(userId),
      env.DB.prepare(
        "INSERT INTO members (id, team_id, user_id, name, role, created_at) VALUES (?, ?, ?, 'A', 'admin', 0)",
      ).bind(memberId, teamId, userId),
    ]);
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
    const member = await env.DB.prepare("SELECT user_id FROM members WHERE id = ?")
      .bind(memberId)
      .first();
    expect(member).toEqual({ user_id: null });
  });

  it("records audit rows as coming from the web unless told otherwise", async () => {
    const teamId = await addTeam();
    await env.DB.prepare(
      "INSERT INTO audit_log (id, team_id, action, at) VALUES ('audit-1', ?, 'x', 0)",
    )
      .bind(teamId)
      .run();
    const row = await env.DB.prepare("SELECT source FROM audit_log WHERE id = 'audit-1'").first();
    expect(row).toEqual({ source: "web" });
  });
});

describe("migration 0005 on teams that already exist", () => {
  // The statements that fill in slug and task_prefix for teams made before the columns existed,
  // then the unique index the migration creates after them.
  const backfill = migration0005
    .split("--> statement-breakpoint")
    .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
    .filter((s) => s.startsWith("UPDATE `teams`") || s.includes("`teams_slug_idx`"));

  const addOldTeam = async (id: string, name: string) => {
    await env.DB.prepare("INSERT INTO teams (id, name, changed_at, created_at) VALUES (?, ?, 0, 0)")
      .bind(id, name)
      .run();
    return id;
  };

  it("gives each team a slug and task prefix from its name", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM teams"),
      env.DB.prepare("DROP INDEX teams_slug_idx"),
    ]);
    const ids = {
      kovaan: await addOldTeam("01AAAAAAAAAAAAAAAAAAAAAAAA", "Kovaan"),
      twin: await addOldTeam("01BBBBBBBBBBBBBBBBBBBBBBBB", "Kovaan"),
      spaced: await addOldTeam("01CCCCCCCCCCCCCCCCCCCCCCCC", "  Big  Team "),
      symbols: await addOldTeam("01DDDDDDDDDDDDDDDDDDDDD9XK", "Café & Co"),
      digits: await addOldTeam("01EEEEEEEEEEEEEEEEEEEEEEEE", "42"),
    };
    expect(backfill).toHaveLength(6);
    await env.DB.batch(backfill.map((s) => env.DB.prepare(s)));
    const { results } = await env.DB.prepare(
      "SELECT id, slug, task_prefix FROM teams ORDER BY id",
    ).all();
    expect(results).toEqual([
      { id: ids.kovaan, slug: "kovaan", task_prefix: "KOV" },
      { id: ids.twin, slug: "kovaan-bbbbbb", task_prefix: "KOV" },
      { id: ids.spaced, slug: "big-team", task_prefix: "BIG" },
      { id: ids.symbols, slug: "team-ddddd9xk", task_prefix: "TEA" },
      { id: ids.digits, slug: "42", task_prefix: "TSK" },
    ]);
  });
});

describe("migration 0006 on members that already exist", () => {
  // Everything after the new column exists: the role and email updates, then the unique index.
  const upgrade = migration0006
    .split("--> statement-breakpoint")
    .map((s) => s.replace(/^\s*--.*$/gm, "").trim())
    .filter((s) => s.startsWith("UPDATE") || s.includes("`members_team_email_idx`"));

  const team = (id: string) =>
    env.DB.prepare(
      "INSERT INTO teams (id, name, slug, changed_at, created_at) VALUES (?, ?, ?, 0, 0)",
    ).bind(id, `Team ${id}`, `team-${id.toLowerCase()}`);
  const member = (
    id: string,
    teamId: string,
    role: string,
    status: string,
    email: string | null,
    createdAt: number,
  ) =>
    env.DB.prepare(
      "INSERT INTO members (id, team_id, name, email, role, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, teamId, id, email, role, status, createdAt);

  it("maps the old roles, picks one owner per team, and cleans up emails", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM teams"),
      env.DB.prepare("DROP INDEX members_team_email_idx"),
      team("T1"),
      team("T2"),
      // T1: a revoked admin who came first, then two admins. The earliest one not revoked becomes owner.
      member("A0", "T1", "admin", "revoked", null, 1),
      member("A1", "T1", "admin", "active", " Boss@Example.COM ", 2),
      member("A2", "T1", "admin", "active", "second@example.com", 3),
      member("M1", "T1", "member", "active", "lead@example.com", 4),
      member("I1", "T1", "intern", "invited", "LEAD@example.com", 5),
      member("I2", "T1", "intern", "revoked", "", 6),
      // T2: the same address as in T1 is fine; another team.
      member("B1", "T2", "admin", "invited", "boss@example.com", 1),
    ]);
    expect(upgrade).toHaveLength(8);
    await env.DB.batch(upgrade.map((s) => env.DB.prepare(s)));

    const { results } = await env.DB.prepare(
      "SELECT id, role, status, status_before_revoke AS before, email FROM members ORDER BY team_id, created_at",
    ).all();
    expect(results).toEqual([
      { id: "A0", role: "admin", status: "revoked", before: "invited", email: null },
      { id: "A1", role: "owner", status: "active", before: null, email: "boss@example.com" },
      { id: "A2", role: "admin", status: "active", before: null, email: "second@example.com" },
      { id: "M1", role: "lead", status: "active", before: null, email: "lead@example.com" },
      // The same address as an older row: the older one keeps it.
      { id: "I1", role: "member", status: "invited", before: null, email: null },
      { id: "I2", role: "member", status: "revoked", before: "invited", email: null },
      { id: "B1", role: "owner", status: "invited", before: null, email: "boss@example.com" },
    ]);
  });

  it("then refuses a second member with the same address in a team", async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM teams"),
      team("T3"),
      member("X1", "T3", "lead", "active", "x@example.com", 1),
    ]);
    await expect(member("X2", "T3", "member", "invited", "x@example.com", 2).run()).rejects.toThrow(
      /UNIQUE/,
    );
    await member("X3", "T3", "member", "invited", null, 3).run();
    await member("X4", "T3", "member", "invited", null, 4).run();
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

  it("creates the owner, a lead, 3 members and 5 tasks, and can run twice", async () => {
    await seed();
    const count = async (sql: string) =>
      (await env.DB.prepare(sql).first<{ n: number }>())?.n ?? -1;
    expect(await count("SELECT count(*) n FROM teams")).toBe(1);
    expect(await count("SELECT count(*) n FROM members WHERE role = 'owner'")).toBe(1);
    expect(await count("SELECT count(*) n FROM members WHERE role = 'lead'")).toBe(1);
    expect(await count("SELECT count(*) n FROM members WHERE role = 'member'")).toBe(3);
    expect(await count("SELECT count(*) n FROM tasks")).toBe(11);
    expect(await count("SELECT count(*) n FROM skills")).toBe(7);
  });

  it("sets up the team for Asia/Kolkata, with numbered tasks and fake emails", async () => {
    const team = await env.DB.prepare(
      "SELECT slug, task_prefix, timezone, task_seq FROM teams",
    ).first();
    expect(team).toEqual({
      slug: "kovaan",
      task_prefix: "KOV",
      timezone: "Asia/Kolkata",
      task_seq: 11,
    });
    const { results: numbers } = await env.DB.prepare(
      "SELECT number FROM tasks ORDER BY number",
    ).all<{ number: number }>();
    expect(numbers.map((t) => t.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const { results: emails } = await env.DB.prepare("SELECT email FROM members").all<{
      email: string;
    }>();
    expect(emails.every((m) => m.email.endsWith("@example.com"))).toBe(true);
    const labs = await env.DB.prepare(
      "SELECT m.name FROM projects p JOIN members m ON m.id = p.owner_member_id WHERE p.name = 'Labs'",
    ).first();
    expect(labs).toEqual({ name: "Dev Patel" });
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

describe("migration 0009 on tasks that already exist", () => {
  const statements = migration0009
    .split("--> statement-breakpoint")
    .map((sql) => sql.replace(/^\s*--.*$/gm, "").trim())
    .filter(Boolean);

  it("numbers each team's tasks in the order they were made, after any number already given", async () => {
    const now = 1_000;
    const team = (id: string, seq: number, prefix: string | null) =>
      env.DB.prepare(
        "INSERT INTO teams (id, name, task_prefix, task_seq, changed_at, created_at) VALUES (?, 'T', ?, ?, 0, 0)",
      ).bind(id, prefix, seq);
    const project = (id: string, teamId: string) =>
      env.DB.prepare(
        "INSERT INTO projects (id, team_id, name, created_at) VALUES (?, ?, 'P', 0)",
      ).bind(id, teamId);
    const member = (id: string, teamId: string) =>
      env.DB.prepare(
        "INSERT INTO members (id, team_id, name, role, status, created_at) VALUES (?, ?, 'M', 'owner', 'active', 0)",
      ).bind(id, teamId);
    const task = (id: string, teamId: string, createdAt: number, number: number | null) =>
      env.DB.prepare(
        "INSERT INTO tasks (id, team_id, project_id, created_by, title, number, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, teamId, `P${teamId}`, `M${teamId}`, id, number, createdAt, createdAt);

    await env.DB.batch([
      team("A", 0, "AAA"),
      team("B", 5, null),
      project("PA", "A"),
      project("PB", "B"),
      member("MA", "A"),
      member("MB", "B"),
      task("a-late", "A", now + 2, null),
      task("a-early", "A", now, null),
      task("a-tie-2", "A", now + 1, null),
      task("a-tie-1", "A", now + 1, null),
      task("b-numbered", "B", now, 5),
      task("b-new", "B", now + 1, null),
    ]);
    await env.DB.batch(statements.map((sql) => env.DB.prepare(sql)));

    const { results: rows } = await env.DB.prepare(
      "SELECT id, number FROM tasks WHERE team_id IN ('A', 'B') ORDER BY team_id, number",
    ).all();
    expect(rows).toEqual([
      { id: "a-early", number: 1 },
      { id: "a-tie-1", number: 2 },
      { id: "a-tie-2", number: 3 },
      { id: "a-late", number: 4 },
      { id: "b-numbered", number: 5 },
      { id: "b-new", number: 6 },
    ]);
    const { results: teamRows } = await env.DB.prepare(
      "SELECT id, task_seq, task_prefix FROM teams WHERE id IN ('A', 'B') ORDER BY id",
    ).all();
    expect(teamRows).toEqual([
      { id: "A", task_seq: 4, task_prefix: "AAA" },
      { id: "B", task_seq: 6, task_prefix: "TSK" },
    ]);
  });
});
