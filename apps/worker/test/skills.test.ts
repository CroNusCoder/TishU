import {
  addDays,
  MAX_TEAM_SKILLS,
  type SkillMapResponse,
  type SkillRecordResponse,
  type SkillsResponse,
  type SuggestAssigneesResponse,
  type TaskDetail,
  zonedDateTime,
  zonedDay,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { projectAccess, skills, taskSkills, tasks, teams, unavailableDays } from "../src/db/schema";
import { as, db, errorBody, makeTeam } from "./helpers";

/** Step 2.10: skills on tasks and templates, people's records, the grid and assignee suggestions. */

type Team = Awaited<ReturnType<typeof makeTeam>>;

beforeEach(async () => {
  await db().run("DELETE FROM teams");
});

async function newTask(
  team: Team,
  body: { assigneeId?: string | null; skills?: unknown[]; projectId?: string; title?: string },
  who = team.adminId,
) {
  const res = await as(who, "/api/tasks", {
    body: { projectId: team.projectA, title: body.title ?? "Task", ...body },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/** Marks a task done as if its reviewer approved it, on the first round or not. */
const finish = (taskId: string, firstTime = true) =>
  db()
    .update(tasks)
    .set({ status: "done", doneAt: Date.now(), acceptedFirstTime: firstTime })
    .where(eq(tasks.id, taskId));

const detail = async (who: string, id: string) =>
  (await (await as(who, `/api/tasks/${id}`)).json()) as TaskDetail;

const skillMap = async (who: string) => {
  const res = await as(who, "/api/skills/map");
  expect(res.status).toBe(200);
  return (await res.json()) as SkillMapResponse;
};

const suggest = (who: string, query: string) => as(who, `/api/skills/suggest?${query}`);

async function skillId(team: Team, name: string) {
  const res = await as(team.adminId, "/api/skills");
  const body = (await res.json()) as SkillsResponse;
  const found = body.skills.find((s) => s.name === name);
  if (!found) throw new Error(`No skill ${name}`);
  return found.id;
}

async function away(team: Team, memberId: string, fromDay: string, toDay: string) {
  await db().insert(unavailableDays).values({
    id: ulid(),
    teamId: team.teamId,
    memberId,
    fromDay,
    toDay,
    reason: "leave",
    createdBy: memberId,
    createdAt: Date.now(),
  });
}

async function teamZone(team: Team) {
  const [row] = await db()
    .select({ tz: teams.timezone })
    .from(teams)
    .where(eq(teams.id, team.teamId));
  return row?.tz ?? "UTC";
}

describe("skills on tasks", () => {
  it("picks or creates up to five skills in New task, one skill per name whatever the case", async () => {
    const team = await makeTeam();
    const id = await newTask(team, { skills: [{ name: "React" }, { name: " react " }] });
    expect((await detail(team.adminId, id)).skills.map((s) => s.name)).toEqual(["React"]);

    const reactId = await skillId(team, "React");
    const second = await newTask(team, { skills: [{ id: reactId }, { name: "Figma" }] });
    expect((await detail(team.adminId, second)).skills.map((s) => s.name)).toEqual([
      "Figma",
      "React",
    ]);
    const list = (await (await as(team.adminId, "/api/skills")).json()) as SkillsResponse;
    expect(list.skills).toEqual([
      { id: reactId, name: "React", tasks: 2 },
      { id: expect.any(String), name: "Figma", tasks: 1 },
    ]);

    const six = Array.from({ length: 6 }, (_, i) => ({ name: `Skill ${i}` }));
    const res = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Too many", skills: six },
    });
    expect(res.status).toBe(400);
  });

  it("refuses a skill id from another team or one that doesn't exist", async () => {
    const team = await makeTeam("One");
    const other = await makeTeam("Two");
    await newTask(other, { skills: [{ name: "Secret" }] });
    const theirs = await skillId(other, "Secret");

    for (const id of [theirs, ulid()]) {
      const res = await as(team.adminId, "/api/tasks", {
        body: { projectId: team.projectA, title: "T", skills: [{ id }] },
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(errorBody("bad_request"));
    }
    const rows = await db().select().from(taskSkills).where(eq(taskSkills.teamId, team.teamId));
    expect(rows).toEqual([]);
  });

  it("replaces a task's skills in task edit, for people who may edit the task", async () => {
    const team = await makeTeam();
    const id = await newTask(team, { assigneeId: team.internId, skills: [{ name: "Copy" }] });

    const res = await as(team.adminId, `/api/tasks/${id}/skills`, {
      method: "PUT",
      body: { skills: [{ name: "Research" }, { name: "Writing" }] },
    });
    expect(res.status).toBe(200);
    expect(
      ((await res.json()) as { skills: { name: string }[] }).skills.map((s) => s.name),
    ).toEqual(["Research", "Writing"]);

    // The intern can see the task, but didn't create it.
    const denied = await as(team.internId, `/api/tasks/${id}/skills`, {
      method: "PUT",
      body: { skills: [] },
    });
    expect(denied.status).toBe(403);
    expect((await detail(team.internId, id)).skills.map((s) => s.name)).toEqual([
      "Research",
      "Writing",
    ]);

    // Another team's task is not there at all.
    const other = await makeTeam("Other");
    const theirs = await newTask(other, {});
    const hidden = await as(team.adminId, `/api/tasks/${theirs}/skills`, {
      method: "PUT",
      body: { skills: [] },
    });
    expect(hidden.status).toBe(404);
  });

  it("two people typing the same new name at once get one skill", async () => {
    const team = await makeTeam();
    await Promise.all([
      newTask(team, { skills: [{ name: "Video" }] }),
      newTask(team, { skills: [{ name: "video" }] }),
    ]);
    const rows = await db().select().from(skills).where(eq(skills.teamId, team.teamId));
    expect(rows.map((r) => r.name)).toHaveLength(1);
    const links = await db().select().from(taskSkills).where(eq(taskSkills.teamId, team.teamId));
    expect(links).toHaveLength(2);
  });

  it("caps the team's list of skills", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const rows = Array.from({ length: MAX_TEAM_SKILLS }, (_, i) => ({
      id: ulid(),
      teamId: team.teamId,
      name: `S${i}`,
      nameKey: `s${i}`,
      createdAt: now,
    }));
    for (let i = 0; i < rows.length; i += 15)
      await db()
        .insert(skills)
        .values(rows.slice(i, i + 15));

    const res = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "T", skills: [{ name: "One more" }] },
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(errorBody("too_many_skills"));
    // An existing name is still fine.
    await newTask(team, { skills: [{ name: "s1" }] });
  });

  it("is closed to guests", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    for (const path of ["/api/skills", "/api/skills/map", `/api/skills/people/${team.adminId}`]) {
      expect((await as(guest, path)).status).toBe(404);
    }
  });
});

describe("skill records", () => {
  /** Asha has 3 finished React tasks (2 first time) and 1 Figma; Bina 1 React; plus noise that mustn't count. */
  async function history() {
    const team = await makeTeam();
    const asha = await team.addMember("Asha", "member");
    const bina = await team.addMember("Bina", "member");
    for (const id of [asha, bina]) await team.grant(id, team.projectA);
    for (const firstTime of [true, true, false]) {
      await finish(
        await newTask(team, { assigneeId: asha, skills: [{ name: "React" }] }),
        firstTime,
      );
    }
    await finish(await newTask(team, { assigneeId: asha, skills: [{ name: "Figma" }] }));
    await finish(await newTask(team, { assigneeId: bina, skills: [{ name: "React" }] }), false);
    // Not finished, archived, or in a project the intern can't see: none of these count for the intern.
    await newTask(team, { assigneeId: asha, skills: [{ name: "React" }] });
    const archived = await newTask(team, { assigneeId: asha, skills: [{ name: "React" }] });
    await finish(archived);
    await db().update(tasks).set({ archivedAt: Date.now() }).where(eq(tasks.id, archived));
    await team.grant(asha, team.projectB);
    await finish(
      await newTask(team, {
        assigneeId: asha,
        projectId: team.projectB,
        skills: [{ name: "Sales" }],
      }),
    );
    return { team, asha, bina };
  }

  it("counts finished tasks per skill and first-time approvals, by query", async () => {
    const { team, asha } = await history();
    const res = await as(team.adminId, `/api/skills/people/${asha}`);
    expect(res.status).toBe(200);
    expect((await res.json()) as SkillRecordResponse).toEqual({
      memberId: asha,
      counts: true,
      skills: [
        { skillId: expect.any(String), name: "React", approved: 3, firstTime: 2 },
        { skillId: expect.any(String), name: "Figma", approved: 1, firstTime: 1 },
        { skillId: expect.any(String), name: "Sales", approved: 1, firstTime: 1 },
      ],
    });
  });

  it("shows a member their own counts, and only other people's top skills", async () => {
    const { asha, bina } = await history();

    const own = (await (
      await as(asha, `/api/skills/people/${asha}`)
    ).json()) as SkillRecordResponse;
    expect(own.counts).toBe(true);
    expect(own.skills.map((s) => [s.name, s.approved])).toEqual([
      ["React", 3],
      ["Figma", 1],
      ["Sales", 1],
    ]);

    const theirs = (await (
      await as(bina, `/api/skills/people/${asha}`)
    ).json()) as SkillRecordResponse;
    expect(theirs.counts).toBe(false);
    // Bina can't see project B, so Sales isn't there for her.
    expect(theirs.skills).toEqual([
      { skillId: expect.any(String), name: "React", approved: null, firstTime: null },
      { skillId: expect.any(String), name: "Figma", approved: null, firstTime: null },
    ]);

    const map = await skillMap(bina);
    expect(map.grid).toBeNull();
    const ashaRow = map.people.find((p) => p.memberId === asha);
    expect(ashaRow).toEqual({
      memberId: asha,
      name: "Asha",
      counts: false,
      top: [
        { skillId: expect.any(String), name: "React", approved: null, firstTime: null },
        { skillId: expect.any(String), name: "Figma", approved: null, firstTime: null },
      ],
    });
    expect(map.people.find((p) => p.memberId === bina)).toMatchObject({
      counts: true,
      top: [{ name: "React", approved: 1, firstTime: 0 }],
    });
    expect(JSON.stringify(map)).not.toContain("Sales");
  });

  it("gives owners, admins and leads the people × skills grid", async () => {
    const { team, asha, bina } = await history();
    const admin = await team.addMember("Ada", "admin");
    await team.own(team.memberId, team.projectA);

    for (const who of [team.adminId, admin, team.memberId]) {
      const map = await skillMap(who);
      expect(map.grid).not.toBeNull();
      expect(map.people.find((p) => p.memberId === asha)?.counts).toBe(true);
      const cell = (memberId: string, name: string) => {
        const skill = map.grid?.skills.find((s) => s.name === name);
        return map.grid?.cells.find((c) => c.memberId === memberId && c.skillId === skill?.id);
      };
      expect(cell(asha, "React")).toMatchObject({ approved: 3, firstTime: 2 });
      expect(cell(bina, "React")).toMatchObject({ approved: 1, firstTime: 0 });
      // The lead was only given project A's branch; the owner and admin see project B too.
      expect(cell(asha, "Sales")?.approved ?? 0).toBe(who === team.memberId ? 0 : 1);
    }
    const ownerGrid = (await skillMap(team.adminId)).grid;
    expect(ownerGrid?.skills.map((s) => s.name)).toEqual(["React", "Figma", "Sales"]);
  });

  it("returns 404 for someone on another team", async () => {
    const { team } = await history();
    const other = await makeTeam("Other");
    expect((await as(team.adminId, `/api/skills/people/${other.internId}`)).status).toBe(404);
    expect(JSON.stringify(await skillMap(other.adminId)).includes("React")).toBe(false);
  });
});

describe("assignee suggestions", () => {
  async function setup() {
    const team = await makeTeam();
    const people: Record<string, string> = {};
    for (const name of ["Asha", "Bina", "Chen", "Dev", "Esha"]) {
      people[name] = await team.addMember(name, "member");
      await team.grant(people[name], team.projectA);
    }
    const id = (name: string) => people[name] ?? "";
    const done = async (name: string, skill: string, n: number) => {
      for (let i = 0; i < n; i += 1)
        await finish(await newTask(team, { assigneeId: id(name), skills: [{ name: skill }] }));
    };
    const open = async (name: string, n: number) => {
      for (let i = 0; i < n; i += 1) await newTask(team, { assigneeId: id(name) });
    };
    // Bina leads on React; Asha and Chen tie, Chen has less on; Dev has one; Esha has none.
    await done("Bina", "React", 3);
    await done("Asha", "React", 2);
    await done("Chen", "React", 1);
    await done("Chen", "Node", 1);
    await done("Dev", "React", 1);
    await open("Asha", 2);
    await open("Bina", 5);
    return { team, id, react: await skillId(team, "React"), node: await skillId(team, "Node") };
  }

  it("ranks by finished tasks in the chosen skills, then fewer open tasks, and keeps three", async () => {
    const { team, id, react, node } = await setup();
    const res = await suggest(team.adminId, `projectId=${team.projectA}&skillIds=${react},${node}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as SuggestAssigneesResponse;
    expect(body.suggestions).toEqual([
      { memberId: id("Bina"), name: "Bina", approved: 3, openTasks: 5, away: false },
      { memberId: id("Chen"), name: "Chen", approved: 2, openTasks: 0, away: false },
      { memberId: id("Asha"), name: "Asha", approved: 2, openTasks: 2, away: false },
    ]);

    const nodeOnly = (await (
      await suggest(team.adminId, `projectId=${team.projectA}&skillIds=${node}`)
    ).json()) as SuggestAssigneesResponse;
    // Nobody else has a finished Node task, so nobody else is suggested.
    expect(nodeOnly.suggestions.map((s) => s.name)).toEqual(["Chen"]);
  });

  it("marks people away today or on the due day", async () => {
    const { team, id, react } = await setup();
    const tz = await teamZone(team);
    const today = zonedDay(Date.now(), tz);
    const dueDay = addDays(today, 3);
    await away(team, id("Bina"), today, today);
    await away(team, id("Asha"), dueDay, dueDay);
    // Long past: doesn't count.
    await away(team, id("Chen"), addDays(today, -30), addDays(today, -20));

    const now = (await (
      await suggest(team.adminId, `projectId=${team.projectA}&skillIds=${react}`)
    ).json()) as SuggestAssigneesResponse;
    expect(now.suggestions.map((s) => [s.name, s.away])).toEqual([
      ["Bina", true],
      ["Asha", false],
      ["Chen", false],
    ]);

    const dueAt = zonedDateTime(dueDay, "18:00", tz);
    const due = (await (
      await suggest(team.adminId, `projectId=${team.projectA}&skillIds=${react}&dueAt=${dueAt}`)
    ).json()) as SuggestAssigneesResponse;
    expect(due.suggestions.map((s) => [s.name, s.away])).toEqual([
      ["Bina", true],
      ["Asha", true],
      ["Chen", false],
    ]);
  });

  it("only suggests people who can see the project, and never guests or people who left", async () => {
    const { team, id, react } = await setup();
    await db()
      .delete(projectAccess)
      .where(
        and(eq(projectAccess.memberId, id("Bina")), eq(projectAccess.projectId, team.projectA)),
      );
    const guest = await team.addMember("Gita", "guest");
    await team.grant(guest, team.projectA);
    const res = (await (
      await suggest(team.adminId, `projectId=${team.projectA}&skillIds=${react}`)
    ).json()) as SuggestAssigneesResponse;
    expect(res.suggestions.map((s) => s.name)).toEqual(["Asha", "Chen", "Dev"]);
  });

  it("is for people who may give work to others in that project", async () => {
    const { team, react } = await setup();
    // A member without the team switch makes tasks only for themselves.
    expect(
      (await suggest(team.internId, `projectId=${team.projectA}&skillIds=${react}`)).status,
    ).toBe(404);
    // A lead outside their own branch.
    expect(
      (await suggest(team.memberId, `projectId=${team.projectA}&skillIds=${react}`)).status,
    ).toBe(404);
    await team.own(team.memberId, team.projectA);
    expect(
      (await suggest(team.memberId, `projectId=${team.projectA}&skillIds=${react}`)).status,
    ).toBe(200);

    // With the switch on, a member gets the names and who is away, but not other people's counts.
    await as(team.adminId, "/api/team/settings", {
      method: "PATCH",
      body: { membersCanAssign: true },
    });
    const res = await suggest(team.internId, `projectId=${team.projectA}&skillIds=${react}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as SuggestAssigneesResponse;
    expect(body.suggestions[0]).toMatchObject({ name: "Bina", approved: null, openTasks: null });
  });

  it("refuses another team's project or skill", async () => {
    const { team, react } = await setup();
    const other = await makeTeam("Other");
    await newTask(other, { skills: [{ name: "Elsewhere" }] });
    const theirs = await skillId(other, "Elsewhere");
    expect(
      (await suggest(team.adminId, `projectId=${other.projectA}&skillIds=${react}`)).status,
    ).toBe(404);
    expect(
      (await suggest(team.adminId, `projectId=${team.projectA}&skillIds=${theirs}`)).status,
    ).toBe(400);
    expect((await suggest(team.adminId, `projectId=${team.projectA}&skillIds=`)).status).toBe(400);
  });
});

describe("skills on templates", () => {
  it("carries skills from a template's steps to the tasks it makes", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/templates", {
      body: {
        title: "Launch",
        steps: [
          { dayOffset: 0, title: "Write post", skills: [{ name: "Writing" }] },
          {
            dayOffset: 1,
            title: "Design banner",
            skills: [{ name: "Design" }, { name: "writing" }],
          },
          { dayOffset: 2, title: "Ship" },
        ],
      },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const list = (await (await as(team.adminId, "/api/templates")).json()) as {
      templates: { id: string; steps: { skills: { name: string }[] }[] }[];
    };
    const saved = list.templates.find((t) => t.id === id);
    expect(saved?.steps.map((s) => s.skills.map((k) => k.name))).toEqual([
      ["Writing"],
      ["Design", "Writing"],
      [],
    ]);

    const used = await as(team.adminId, `/api/templates/${id}/use`, {
      body: { projectId: team.projectA, startDay: "2026-12-14" },
    });
    expect(used.status).toBe(201);
    const made = await db().select().from(tasks).where(eq(tasks.teamId, team.teamId));
    const skillsOf = async (title: string) => {
      const task = made.find((t) => t.title === title);
      return (await detail(team.adminId, task?.id ?? "")).skills.map((s) => s.name);
    };
    expect(await skillsOf("Write post")).toEqual(["Writing"]);
    expect(await skillsOf("Design banner")).toEqual(["Design", "Writing"]);
    expect(await skillsOf("Ship")).toEqual([]);
  });
});
