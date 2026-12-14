import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { tasks, teams } from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

// One describe per row of the "Who can" table in tech-plan §6.

type Team = Awaited<ReturnType<typeof makeTeam>>;

const ROLES = ["adminId", "memberId", "internId"] as const;

const setSettings = (team: Team, settings: Partial<typeof teams.$inferInsert>) =>
  db().update(teams).set(settings).where(eq(teams.id, team.teamId));

async function addTask(team: Team, assigneeId: string | null, projectId = team.projectA) {
  const id = ulid();
  const now = Date.now();
  await db().insert(tasks).values({
    id,
    teamId: team.teamId,
    projectId,
    title: "T",
    assigneeId,
    createdBy: team.adminId,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

describe("See projects: admin all; member and intern assigned", () => {
  const seen = async (team: Team, who: string) => {
    const res = await as(who, "/api/me");
    return ((await res.json()) as { projects: { id: string }[] }).projects.map((p) => p.id);
  };

  it("an admin sees all", async () => {
    const team = await makeTeam();
    expect((await seen(team, team.adminId)).sort()).toEqual([team.projectA, team.projectB].sort());
    expect((await as(team.adminId, `/api/projects/${team.projectB}`)).status).toBe(200);
  });

  it("a member sees only assigned", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectB);
    expect(await seen(team, team.memberId)).toEqual([team.projectB]);
    expect((await as(team.memberId, `/api/projects/${team.projectB}`)).status).toBe(200);
    expect((await as(team.memberId, `/api/projects/${team.projectA}`)).status).toBe(404);
  });

  it("an intern sees only assigned", async () => {
    const team = await makeTeam();
    expect(await seen(team, team.internId)).toEqual([team.projectA]);
    expect((await as(team.internId, `/api/projects/${team.projectA}`)).status).toBe(200);
    expect((await as(team.internId, `/api/projects/${team.projectB}`)).status).toBe(404);
  });
});

describe("Add and edit prompts: admin yes; member yes; intern by team setting, default on", () => {
  const prompt = { title: "P", body: "Hello {name}" };
  const add = (who: string) => as(who, "/api/prompts", { body: prompt });
  const edit = (who: string, id: string) =>
    as(who, `/api/prompts/${id}`, { method: "PATCH", body: { body: "Changed" } });
  const newPromptId = async (who: string) => ((await (await add(who)).json()) as { id: string }).id;

  it.each(["adminId", "memberId"] as const)("%s can add and edit", async (role) => {
    const team = await makeTeam();
    // The intern setting makes no difference to them.
    await setSettings(team, { membersCanEditPrompts: false });
    expect((await add(team[role])).status).toBe(201);
    const id = await newPromptId(team[role]);
    const edited = await edit(team[role], id);
    expect(edited.status).toBe(200);
    expect(await edited.json()).toEqual({ version: 2 });
  });

  it("an intern can by default", async () => {
    const team = await makeTeam();
    expect((await add(team.internId)).status).toBe(201);
    const id = await newPromptId(team.internId);
    expect((await edit(team.internId, id)).status).toBe(200);
  });

  it("an intern can't once the setting is off", async () => {
    const team = await makeTeam();
    const id = await newPromptId(team.adminId);
    await setSettings(team, { membersCanEditPrompts: false });
    expect((await add(team.internId)).status).toBe(403);
    expect((await edit(team.internId, id)).status).toBe(403);
  });

  it("can't touch another team's prompt", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const id = await newPromptId(other.adminId);
    expect((await edit(team.adminId, id)).status).toBe(404);
  });
});

describe("Create tasks for others: owner yes; lead in own branches; member by team setting, default off", () => {
  const create = (who: string, projectId: string, assigneeId?: string | null) =>
    as(who, "/api/tasks", { body: { projectId, title: "New", assigneeId } });

  it("an admin can", async () => {
    const team = await makeTeam();
    expect((await create(team.adminId, team.projectA, team.internId)).status).toBe(201);
  });

  it("a lead can in their own branch, and under it", async () => {
    const team = await makeTeam();
    const child = await team.addProject("Child", team.projectA);
    await team.grant(team.internId, child);
    await team.own(team.memberId, team.projectA);
    expect((await create(team.memberId, team.projectA, team.internId)).status).toBe(201);
    expect((await create(team.memberId, child, team.internId)).status).toBe(201);
  });

  it("a lead can't where they only have access", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    expect((await create(team.memberId, team.projectA, team.internId)).status).toBe(403);
    expect((await create(team.memberId, team.projectA, team.memberId)).status).toBe(403);
  });

  it("an intern can't by default", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    const res = await create(team.internId, team.projectA, team.memberId);
    expect(res.status).toBe(403);
  });

  it("an intern can once the setting is on", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    await setSettings(team, { membersCanAssign: true });
    expect((await create(team.internId, team.projectA, team.memberId)).status).toBe(201);
  });

  it("an intern can always create a task for themselves, and no assignee means them", async () => {
    const team = await makeTeam();
    expect((await create(team.internId, team.projectA, team.internId)).status).toBe(201);
    const res = await create(team.internId, team.projectA);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ assigneeId: team.internId });
  });

  it("nobody can create a task in a project they can't see", async () => {
    const team = await makeTeam();
    await setSettings(team, { membersCanAssign: true });
    expect((await create(team.internId, team.projectB, team.internId)).status).toBe(404);
    expect((await create(team.memberId, team.projectB)).status).toBe(404);
  });

  it("nobody can assign someone from another team, or someone who can't see the project", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    expect((await create(team.adminId, team.projectA, other.internId)).status).toBe(400);
    expect((await create(team.adminId, team.projectB, team.internId)).status).toBe(400);
  });

  it("nobody can assign someone revoked", async () => {
    const team = await makeTeam();
    const gone = await team.addMember("Gone", "admin", "revoked");
    expect((await create(team.adminId, team.projectA, gone)).status).toBe(400);
  });
});

describe("Mark own tasks done, comment, check in: everyone", () => {
  it.each(ROLES)("%s can mark their own task done", async (role) => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    const id = await addTask(team, team[role]);
    const res = await as(team[role], `/api/tasks/${id}`, {
      method: "PATCH",
      body: { status: "done" },
    });
    expect(res.status).toBe(200);
    const [row] = await db().select().from(tasks).where(eq(tasks.id, id));
    expect(row?.status).toBe("done");
    expect(row?.doneAt).not.toBeNull();
  });

  it.each(["memberId", "internId"] as const)(
    "%s can't change someone else's task",
    async (role) => {
      const team = await makeTeam();
      await team.grant(team.memberId, team.projectA);
      const id = await addTask(team, team.adminId);
      const res = await as(team[role], `/api/tasks/${id}`, {
        method: "PATCH",
        body: { status: "done" },
      });
      expect(res.status).toBe(403);
    },
  );

  it("an admin can change anyone's task", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.internId);
    const res = await as(team.adminId, `/api/tasks/${id}`, {
      method: "PATCH",
      body: { status: "doing" },
    });
    expect(res.status).toBe(200);
  });

  it.each(ROLES)("%s can comment on a task they can see", async (role) => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    const id = await addTask(team, team.adminId);
    const res = await as(team[role], `/api/tasks/${id}/comments`, { body: { body: "Hi" } });
    expect(res.status).toBe(201);
  });

  it("nobody can comment on a task they can't see", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, team.projectB);
    const res = await as(team.internId, `/api/tasks/${id}/comments`, { body: { body: "Hi" } });
    expect(res.status).toBe(404);
  });

  it.each(ROLES)("%s can check in on a project they can see", async (role) => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    const res = await as(team[role], "/api/checkins", {
      body: { projectId: team.projectA, done: "Stuff" },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: expect.any(String),
      day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });

  it("a second check-in the same day replaces the first", async () => {
    const team = await makeTeam();
    const post = (done: string) =>
      as(team.internId, "/api/checkins", { body: { projectId: team.projectA, done } });
    expect((await post("First")).status).toBe(201);
    expect((await post("Second")).status).toBe(201);
    const rows = await db().all<{ done: string }>(
      `SELECT done FROM checkins WHERE member_id = '${team.internId}'`,
    );
    expect(rows).toEqual([{ done: "Second" }]);
  });

  it("nobody can check in on a project they can't see", async () => {
    const team = await makeTeam();
    const res = await as(team.internId, "/api/checkins", { body: { projectId: team.projectB } });
    expect(res.status).toBe(404);
  });
});

describe("Add, edit, revoke or reset members; team settings: owner and admin only", () => {
  const managersOnly: [string, string, unknown][] = [
    ["GET", "/api/members", undefined],
    ["GET", "/api/members/options", undefined],
    ["POST", "/api/members", { name: "X", email: "x@example.com", role: "member" }],
    ["PATCH", "/api/members/TARGET", { name: "Renamed" }],
    ["POST", "/api/members/TARGET/reset-sign-in", {}],
    ["POST", "/api/members/TARGET/revoke", {}],
    ["POST", "/api/members/TARGET/restore", {}],
    ["PATCH", "/api/team/settings", { membersCanAssign: true }],
  ];

  it.each(["memberId", "internId", "guestId"] as const)(
    "%s gets the same 404 as a route that isn't there",
    async (who) => {
      const team = await makeTeam();
      const guestId = await team.addMember("Guest", "guest");
      const actor = who === "guestId" ? guestId : team[who];
      for (const [method, path, body] of managersOnly) {
        const res = await as(actor, path.replace("TARGET", team.adminId), { method, body });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    },
  );

  it.each(["owner", "admin"] as const)("an %s can do every one", async (role) => {
    const team = await makeTeam();
    const actor = role === "owner" ? team.adminId : await team.addMember("Admin two", "admin");
    const target = await team.addMember("Target", "member");
    for (const [method, path, body] of managersOnly) {
      const res = await as(actor, path.replace("TARGET", target), { method, body });
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
    }
  });
});
