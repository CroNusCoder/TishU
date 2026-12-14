import { env } from "cloudflare:workers";
import type { SearchResponse } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { buildSeed } from "../src/db/seed";
import { members, tasks } from "../src/db/schema";
import { as, db, errorBody, fetchWorker, makeTeam, signIn } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

beforeEach(async () => {
  await db().run("DELETE FROM join_attempts");
});

const search = async (who: string, q: string) => {
  const res = await as(who, `/api/search?q=${encodeURIComponent(q)}`);
  expect(res.status, q).toBe(200);
  return (await res.json()) as SearchResponse;
};

const titles = async (who: string, q: string) => (await search(who, q)).tasks.map((t) => t.title);

async function addTask(team: Team, title: string, fields: Record<string, unknown> = {}) {
  const res = await as(team.adminId, "/api/tasks", {
    body: { projectId: team.projectA, title, ...fields },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function addFile(who: string, taskId: string, name: string) {
  const { token } = await signIn(who);
  const res = await fetchWorker(`https://tishu.test/api/tasks/${taskId}/files`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "text/plain",
      "x-filename": encodeURIComponent(name),
    },
    body: "x",
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

describe("matching", () => {
  it("matches by prefix and ignores case: mcq finds MCQs", async () => {
    const team = await makeTeam();
    await addTask(team, "Draft 20 MCQs for Python basics");
    await addTask(team, "Fix the timer");
    expect(await titles(team.adminId, "mcq")).toEqual(["Draft 20 MCQs for Python basics"]);
    expect(await titles(team.adminId, "PYTH")).toEqual(["Draft 20 MCQs for Python basics"]);
  });

  it("every word must match, in any order", async () => {
    const team = await makeTeam();
    await addTask(team, "Draft MCQs for Python");
    await addTask(team, "Draft a Tamil lesson");
    expect(await titles(team.adminId, "python draft")).toEqual(["Draft MCQs for Python"]);
    expect(await titles(team.adminId, "python tamil")).toEqual([]);
  });

  it("searches a task's details too", async () => {
    const team = await makeTeam();
    await addTask(team, "A task", { details: "Topics: loops and lists" });
    expect(await titles(team.adminId, "loops")).toEqual(["A task"]);
  });

  it("ranks a closer match first", async () => {
    const team = await makeTeam();
    await addTask(
      team,
      "A long task with many other words about timers and many more besides that",
    );
    await addTask(team, "Timers");
    expect((await titles(team.adminId, "timers"))[0]).toBe("Timers");
  });

  it("finds names in other languages", async () => {
    const team = await makeTeam();
    await addTask(team, "தமிழ் lesson audio");
    expect(await titles(team.adminId, "தமிழ்")).toEqual(["தமிழ் lesson audio"]);
  });

  it("gives nothing for nothing, without using up an attempt", async () => {
    const team = await makeTeam();
    await addTask(team, "A task");
    for (const q of ["", "   ", "!!!", "***"]) {
      expect(await search(team.adminId, q)).toMatchObject({ tokens: [], tasks: [] });
    }
    const rows = await db().all("SELECT * FROM join_attempts");
    expect(rows).toEqual([]);
  });

  it.each([
    'mcq"',
    '"mcq',
    "mcq*",
    "text:mcq",
    "ref_id:mcq",
    "team_id:mcq",
    "mcq OR timer",
    "NEAR(mcq timer)",
    "mcq AND",
    "(mcq",
    "- mcq",
    "^mcq",
    "{mcq}",
    "mcq'; DROP TABLE tasks; --",
  ])("FTS5 syntax is just text: %s", async (q) => {
    const team = await makeTeam();
    await addTask(team, "Draft MCQs");
    const res = await as(team.adminId, `/api/search?q=${encodeURIComponent(q)}`);
    expect(res.status).toBe(200);
  });

  it("can't reach other columns: searching a team's id finds nothing", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "A task");
    expect(await titles(team.adminId, id)).toEqual([]);
    expect(await titles(team.adminId, team.teamId)).toEqual([]);
  });

  it("rejects a query that's too long or has extra parameters", async () => {
    const team = await makeTeam();
    expect((await as(team.adminId, `/api/search?q=${"x".repeat(101)}`)).status).toBe(400);
    expect((await as(team.adminId, "/api/search?q=x&team=y")).status).toBe(400);
    expect((await as(team.adminId, "/api/search")).status).toBe(400);
  });
});

describe("what each kind returns", () => {
  it("groups tasks, prompts, comments, check-ins and files", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team, "Draft MCQs", { assigneeId: team.internId });
    await as(team.adminId, `/api/tasks/${taskId}/comments`, { body: { body: "More MCQs please" } });
    await as(team.adminId, "/api/prompts", {
      body: { title: "MCQ generator", tag: "Content", body: "Create {count}" },
    });
    await as(team.internId, "/api/checkins", {
      body: { projectId: team.projectA, done: "Wrote 10 MCQs", next: "More" },
    });
    await addFile(team.internId, taskId, "python-basics-mcq-draft.pdf");

    const found = await search(team.adminId, "mcq");
    expect(found.tokens).toEqual(["mcq"]);
    expect(found.tasks[0]).toMatchObject({
      title: "Draft MCQs",
      projectName: "Project A",
      assigneeName: "Intern",
    });
    expect(found.prompts[0]).toMatchObject({
      title: "MCQ generator",
      tag: "Content",
      currentVersion: 1,
    });
    expect(found.comments[0]).toMatchObject({
      taskId,
      taskTitle: "Draft MCQs",
      authorName: "Admin",
      body: "More MCQs please",
    });
    expect(found.checkins[0]).toMatchObject({
      memberName: "Intern",
      projectName: "Project A",
      text: "Wrote 10 MCQs · More",
    });
    expect(found.files[0]).toMatchObject({
      taskId,
      taskTitle: "Draft MCQs",
      filename: "python-basics-mcq-draft.pdf",
    });
  });
});

describe("limited to what the member may see", () => {
  it("an intern can't find tasks from projects they aren't on", async () => {
    const team = await makeTeam();
    await addTask(team, "Visible zebra");
    await addTask(team, "Hidden zebra", { projectId: team.projectB });
    expect(await titles(team.internId, "zebra")).toEqual(["Visible zebra"]);
    expect((await titles(team.adminId, "zebra")).sort()).toEqual(["Hidden zebra", "Visible zebra"]);
    expect(await titles(team.internId, "hidden")).toEqual([]);
  });

  it("nor their comments, files or check-ins", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectB);
    const taskId = await addTask(team, "Hidden", { projectId: team.projectB });
    await as(team.adminId, `/api/tasks/${taskId}/comments`, { body: { body: "secret walrus" } });
    await addFile(team.adminId, taskId, "walrus.txt");
    await as(team.memberId, "/api/checkins", {
      body: { projectId: team.projectB, done: "secret walrus work" },
    });

    const intern = await search(team.internId, "walrus");
    expect(intern).toMatchObject({ comments: [], files: [], checkins: [] });
    const admin = await search(team.adminId, "walrus");
    expect(admin.comments).toHaveLength(1);
    expect(admin.files).toHaveLength(1);
    expect(admin.checkins).toHaveLength(1);
  });

  it("access to a parent covers what's under it, and a child's access doesn't reach up", async () => {
    const team = await makeTeam();
    const child = await team.addProject("Child", team.projectA);
    await addTask(team, "Child otter", { projectId: child });
    expect(await titles(team.internId, "otter")).toEqual(["Child otter"]);
    await addTask(team, "Parent badger", { projectId: team.projectB });
    const below = await team.addProject("Below", team.projectB);
    await team.grant(team.memberId, below);
    expect(await titles(team.memberId, "badger")).toEqual([]);
  });

  it("nothing crosses teams, whoever asks", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const taskId = await addTask(other, "Their heron");
    await as(other.adminId, `/api/tasks/${taskId}/comments`, { body: { body: "heron" } });
    await addFile(other.adminId, taskId, "heron.txt");
    await as(other.adminId, "/api/prompts", { body: { title: "heron", body: "heron" } });
    await as(other.adminId, "/api/checkins", {
      body: { projectId: other.projectA, done: "heron" },
    });
    await as(other.adminId, "/api/guides", {
      body: { projectId: null, title: "heron", body: "heron" },
    });
    expect(await search(team.adminId, "heron")).toEqual({
      tokens: ["heron"],
      jump: null,
      tasks: [],
      prompts: [],
      guides: [],
      checkins: [],
      comments: [],
      files: [],
      decisions: [],
    });
  });

  it("everyone on a team can find its prompts, as they can read them anyway", async () => {
    const team = await makeTeam();
    await as(team.adminId, "/api/prompts", { body: { title: "Lynx", body: "x" } });
    expect((await search(team.internId, "lynx")).prompts).toHaveLength(1);
  });

  it("losing access takes effect straight away", async () => {
    const team = await makeTeam();
    await addTask(team, "Moose");
    expect(await titles(team.internId, "moose")).toEqual(["Moose"]);
    await db().run(`DELETE FROM project_access WHERE member_id = '${team.internId}'`);
    expect(await titles(team.internId, "moose")).toEqual([]);
  });

  it("needs a session", async () => {
    const res = await fetchWorker("https://tishu.test/api/search?q=x");
    expect(res.status).toBe(401);
  });
});

describe("kept up to date", () => {
  it("a task's new title replaces its old one, without duplicates", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "Old name");
    await as(team.adminId, `/api/tasks/${id}`, { method: "PATCH", body: { title: "New name" } });
    expect(await titles(team.adminId, "old")).toEqual([]);
    expect(await titles(team.adminId, "new")).toEqual(["New name"]);
    await as(team.adminId, `/api/tasks/${id}`, { method: "PATCH", body: { status: "doing" } });
    expect(await titles(team.adminId, "name")).toEqual(["New name"]);
  });

  it("clearing a task's details takes them out", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "T", { details: "Marmot" });
    await as(team.adminId, `/api/tasks/${id}`, { method: "PATCH", body: { details: null } });
    expect(await titles(team.adminId, "marmot")).toEqual([]);
  });

  it("archiving a task takes it out, with its comments and files", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "Gone falcon");
    await as(team.adminId, `/api/tasks/${id}/comments`, { body: { body: "falcon" } });
    await addFile(team.adminId, id, "falcon.txt");
    await as(team.adminId, `/api/tasks/${id}/archive`, { body: {} });
    expect(await search(team.adminId, "falcon")).toMatchObject({
      tasks: [],
      comments: [],
      files: [],
      decisions: [],
    });
    const rows = await db().all(
      "SELECT rowid FROM search_index WHERE search_index MATCH 'text : falcon'",
    );
    expect(rows).toEqual([]);
  });

  it("moving a task moves its comments and files in search too", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "Moving ibis");
    await as(team.adminId, `/api/tasks/${id}/comments`, { body: { body: "ibis" } });
    await addFile(team.adminId, id, "ibis.txt");
    expect((await search(team.internId, "ibis")).comments).toHaveLength(1);

    await as(team.adminId, `/api/tasks/${id}`, {
      method: "PATCH",
      body: { projectId: team.projectB },
    });
    expect(await search(team.internId, "ibis")).toMatchObject({
      tasks: [],
      comments: [],
      files: [],
      decisions: [],
    });
    expect((await search(team.adminId, "ibis")).comments).toHaveLength(1);

    // And it comes back with a move the other way.
    await as(team.adminId, `/api/tasks/${id}`, {
      method: "PATCH",
      body: { projectId: team.projectA },
    });
    expect((await search(team.internId, "ibis")).files).toHaveLength(1);
  });

  it("a prompt follows its edits, restores, renames and archiving", async () => {
    const team = await makeTeam();
    const made = await as(team.adminId, "/api/prompts", {
      body: { title: "Prompt", body: "wombat" },
    });
    const { id } = (await made.json()) as { id: string };
    const count = async (q: string) => (await search(team.adminId, q)).prompts.length;
    expect(await count("wombat")).toBe(1);

    await as(team.adminId, `/api/prompts/${id}`, { method: "PATCH", body: { body: "numbat" } });
    expect(await count("wombat")).toBe(0);
    expect(await count("numbat")).toBe(1);

    await as(team.adminId, `/api/prompts/${id}/restore`, { body: { version: 1 } });
    expect(await count("wombat")).toBe(1);
    expect(await count("numbat")).toBe(0);

    await as(team.adminId, `/api/prompts/${id}`, { method: "PATCH", body: { title: "Quokka" } });
    expect(await count("quokka")).toBe(1);
    expect(await count("wombat")).toBe(1);

    await as(team.adminId, `/api/prompts/${id}/archive`, { body: {} });
    expect(await count("quokka")).toBe(0);
  });

  it("editing a check-in replaces it", async () => {
    const team = await makeTeam();
    const post = (done: string) =>
      as(team.internId, "/api/checkins", { body: { projectId: team.projectA, done } });
    await post("Cormorant");
    await post("Pelican");
    expect((await search(team.adminId, "cormorant")).checkins).toEqual([]);
    expect((await search(team.adminId, "pelican")).checkins).toHaveLength(1);
  });

  it("deleting a file takes it out", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "T");
    const fileId = await addFile(team.adminId, id, "gannet.txt");
    await as(team.adminId, `/api/files/${fileId}`, { method: "DELETE", body: {} });
    expect((await search(team.adminId, "gannet")).files).toEqual([]);
  });

  it("a stale index row can't show anything", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "Stale puffin");
    // Archived behind the index's back.
    await db().update(tasks).set({ archivedAt: 1 }).where(eq(tasks.id, id));
    expect(await titles(team.adminId, "puffin")).toEqual([]);
  });
});

describe("rate limit", () => {
  it("60 a minute per person, and others aren't affected", async () => {
    const team = await makeTeam();
    await Promise.all(Array.from({ length: 60 }, () => search(team.internId, "x")));
    const res = await as(team.internId, "/api/search?q=x");
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual(errorBody("too_many_searches"));
    expect((await as(team.adminId, "/api/search?q=x")).status).toBe(200);
  });
});

describe("the backfill", () => {
  it("indexes rows that went straight into the tables, as the local seed's do", async () => {
    const statements = buildSeed(Date.now());
    for (const statement of statements) await env.DB.prepare(statement).run();
    const [owner] = await db().select().from(members).where(eq(members.name, "Owner"));
    if (!owner) throw new Error("No owner");
    await db().update(members).set({ status: "active" }).where(eq(members.id, owner.id));

    expect(await titles(owner.id, "arrays")).toEqual(["Write the arrays problem set"]);
    expect((await search(owner.id, "multiple-choice")).prompts[0]?.title).toBe("MCQ generator");

    // Seeding twice doesn't double anything.
    const again = buildSeed(Date.now());
    for (const statement of again) await env.DB.prepare(statement).run();
    const rows = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM search_index WHERE search_index MATCH 'text : arrays'",
    ).first<{ n: number }>();
    expect(rows?.n).toBe(1);
  });
});

async function addGuide(team: Team, title: string, body: string, projectId: string | null) {
  const res = await as(team.adminId, "/api/guides", { body: { projectId, title, body } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const guideTitles = async (who: string, q: string) =>
  (await search(who, q)).guides.map((guide) => guide.title);

describe("guides (step 2.07)", () => {
  it("finds a guide by its title or a word in its body, with its project", async () => {
    const team = await makeTeam();
    await addGuide(
      team,
      "How we write practice questions",
      "Start with a worked example.",
      team.projectA,
    );
    await addGuide(team, "Team style", "Plain words, short sentences.", null);
    const found = await search(team.internId, "worked");
    expect(found.guides).toEqual([
      expect.objectContaining({
        title: "How we write practice questions",
        projectName: expect.any(String),
      }),
    ]);
    expect((await search(team.internId, "plain")).guides).toEqual([
      expect.objectContaining({ title: "Team style", projectName: null }),
    ]);
  });

  it("a project's guide only for people on that project", async () => {
    const team = await makeTeam();
    await addGuide(team, "Lab safety", "goggles", team.projectB);
    expect(await guideTitles(team.adminId, "goggles")).toEqual(["Lab safety"]);
    expect(await guideTitles(team.internId, "goggles")).toEqual([]);
    expect(await guideTitles(team.memberId, "goggles")).toEqual([]);
  });

  it("guests find no team guides or prompts, only what they're given", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    await addGuide(team, "Team ostrich", "ostrich", null);
    await addGuide(team, "Project ostrich", "ostrich", team.projectA);
    await as(team.adminId, "/api/prompts", { body: { title: "ostrich", body: "ostrich" } });
    const found = await search(guest, "ostrich");
    expect(found.guides.map((g) => g.title)).toEqual(["Project ostrich"]);
    expect(found.prompts).toEqual([]);
  });

  it("follows edits, moves, restores and archiving, without duplicates", async () => {
    const team = await makeTeam();
    const id = await addGuide(team, "Old pelican", "first words", team.projectA);
    const edit = (body: unknown) =>
      as(team.adminId, `/api/guides/${id}`, { method: "PATCH", body });

    expect((await edit({ title: "New pelican", body: "second words" })).status).toBe(200);
    expect(await guideTitles(team.adminId, "old")).toEqual([]);
    expect(await guideTitles(team.adminId, "first")).toEqual([]);
    expect(await guideTitles(team.adminId, "pelican")).toEqual(["New pelican"]);

    expect((await edit({ projectId: team.projectB })).status).toBe(200);
    expect(await guideTitles(team.internId, "pelican")).toEqual([]);
    expect((await edit({ projectId: team.projectA })).status).toBe(200);

    const restored = await as(team.adminId, `/api/guides/${id}/restore`, { body: { version: 1 } });
    expect(restored.status).toBe(200);
    expect(await guideTitles(team.adminId, "first")).toEqual(["New pelican"]);
    expect(await guideTitles(team.adminId, "second")).toEqual([]);

    const rows = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM search_index WHERE search_index MATCH ?",
    )
      .bind(`ref_id : "${id}"`)
      .first<{ n: number }>();
    expect(rows?.n).toBe(1);

    expect((await as(team.adminId, `/api/guides/${id}/archive`, { body: {} })).status).toBe(200);
    expect(await guideTitles(team.adminId, "pelican")).toEqual([]);
  });

  it("an edit that loses a race changes nothing in search either", async () => {
    const team = await makeTeam();
    const id = await addGuide(team, "Racing heron", "base text", team.projectA);
    // Someone else's save took version 2 first.
    await db().run(
      `INSERT INTO guide_versions (team_id, guide_id, version, body_md, updated_by, at) VALUES ('${team.teamId}', '${id}', 2, 'theirs', '${team.adminId}', 1)`,
    );
    const res = await as(team.adminId, `/api/guides/${id}`, {
      method: "PATCH",
      body: { body: "lost words" },
    });
    expect(res.status).toBe(409);
    expect(await guideTitles(team.adminId, "lost")).toEqual([]);
    expect(await guideTitles(team.adminId, "base")).toEqual(["Racing heron"]);
  });
});

describe("a task key jumps to the task (step 2.07)", () => {
  async function keyOf(team: Team, id: string) {
    const res = await as(team.adminId, `/api/tasks/${id}`);
    return ((await res.json()) as { key: string }).key;
  }

  it("KOV-42 typed alone, in any case, finds that task", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "Arrays set");
    const key = await keyOf(team, id);
    for (const q of [key, key.toLowerCase(), `  ${key} `]) {
      expect((await search(team.internId, q)).jump, q).toEqual({ id, key, title: "Arrays set" });
    }
  });

  it("no jump for a task they can't open, another team's key, or a key in a sentence", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const hidden = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectB, title: "Hidden" },
    });
    const hiddenId = ((await hidden.json()) as { id: string }).id;
    const hiddenKey = await keyOf(team, hiddenId);
    expect((await search(team.internId, hiddenKey)).jump).toBeNull();
    expect((await search(other.adminId, hiddenKey)).jump).toBeNull();
    expect((await search(team.adminId, `about ${hiddenKey}`)).jump).toBeNull();
    expect((await search(team.adminId, "ZZZZ-1")).jump).toBeNull();
  });

  it("an archived task's key doesn't jump", async () => {
    const team = await makeTeam();
    const id = await addTask(team, "Gone");
    const key = await keyOf(team, id);
    await db().update(tasks).set({ archivedAt: 1 }).where(eq(tasks.id, id));
    expect((await search(team.adminId, key)).jump).toBeNull();
  });
});

describe("the guide backfill", () => {
  it("indexes guides saved straight into the table, and skips archived ones", async () => {
    const { SEARCH_BACKFILL } = await import("../src/db/search-backfill");
    const team = await makeTeam();
    const now = Date.now();
    for (const [id, title, archived] of [
      ["01GUIDEBACKFILL0000000001", "Kingfisher notes", null],
      ["01GUIDEBACKFILL0000000002", "Kingfisher archive", now],
    ] as const) {
      await env.DB.prepare(
        "INSERT INTO guides (id, team_id, project_id, title, body_md, version, updated_by, updated_at, archived_at, created_at) VALUES (?, ?, NULL, ?, 'body', 1, ?, ?, ?, ?)",
      )
        .bind(id, team.teamId, title, team.adminId, now, archived, now)
        .run();
    }
    const guideBackfill = SEARCH_BACKFILL.find((statement) => statement.includes("'guide'"));
    if (!guideBackfill) throw new Error("No guide backfill");
    await env.DB.prepare(guideBackfill).run();
    expect(await guideTitles(team.adminId, "kingfisher")).toEqual(["Kingfisher notes"]);
  });
});
