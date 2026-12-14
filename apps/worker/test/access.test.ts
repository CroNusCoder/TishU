import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { loadPeopleWhoCanSee } from "../src/auth/access";
import { projects, tasks } from "../src/db/schema";
import { as, db, errorBody, makeTeam } from "./helpers";

async function addTask(teamId: string, projectId: string, createdBy: string) {
  const id = ulid();
  const now = Date.now();
  await db().insert(tasks).values({
    id,
    teamId,
    projectId,
    title: "Secret task",
    createdBy,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

describe("across teams", () => {
  it("a member of team A gets 404 on team B's task and project", async () => {
    const teamA = await makeTeam("Alpha");
    const teamB = await makeTeam("Beta");
    const taskB = await addTask(teamB.teamId, teamB.projectA, teamB.adminId);

    for (const who of [teamA.adminId, teamA.memberId, teamA.internId]) {
      const task = await as(who, `/api/tasks/${taskB}`);
      expect(task.status).toBe(404);
      expect(await task.json()).toEqual(errorBody("not_found"));

      const project = await as(who, `/api/projects/${teamB.projectA}`);
      expect(project.status).toBe(404);
      expect(await project.json()).toEqual(errorBody("not_found"));
    }
  });

  it("team B's own admin can read them, so the 404 above isn't just a broken route", async () => {
    const teamB = await makeTeam("Beta");
    const taskB = await addTask(teamB.teamId, teamB.projectA, teamB.adminId);
    expect((await as(teamB.adminId, `/api/tasks/${taskB}`)).status).toBe(200);
    expect((await as(teamB.adminId, `/api/projects/${teamB.projectA}`)).status).toBe(200);
  });

  it("access granted across teams by a bad row still gives nothing", async () => {
    const teamA = await makeTeam("Alpha");
    const teamB = await makeTeam("Beta");
    // A row that should never exist: a member of A with access to B's project.
    await teamA.grant(teamA.internId, teamB.projectB);
    const res = await as(teamA.internId, `/api/projects/${teamB.projectB}`);
    expect(res.status).toBe(404);
  });
});

describe("within a team", () => {
  it("someone without access gets the same 404 as for something that doesn't exist", async () => {
    const team = await makeTeam();
    const task = await addTask(team.teamId, team.projectB, team.adminId);
    for (const path of [`/api/tasks/${task}`, `/api/projects/${team.projectB}`]) {
      const res = await as(team.internId, path);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(errorBody("not_found"));
    }
    expect((await as(team.internId, "/api/tasks/01NOSUCHTASK")).status).toBe(404);
  });

  it("assigned projects are readable", async () => {
    const team = await makeTeam();
    const task = await addTask(team.teamId, team.projectA, team.adminId);
    expect((await as(team.internId, `/api/tasks/${task}`)).status).toBe(200);
    expect((await as(team.internId, `/api/projects/${team.projectA}`)).status).toBe(200);
  });

  it("access to a project includes everything under it", async () => {
    const team = await makeTeam();
    const branch = await team.addProject("Branch");
    const child = await team.addProject("Child", branch);
    const grandchild = await team.addProject("Grandchild", child);
    const member = await team.addMember("Lead", "lead");
    await team.grant(member, branch);
    expect((await as(member, `/api/projects/${grandchild}`)).status).toBe(200);
    expect((await as(member, `/api/projects/${team.projectA}`)).status).toBe(404);
  });

  it("access to a project doesn't include the branch above it", async () => {
    const team = await makeTeam();
    const branch = await team.addProject("Branch");
    const child = await team.addProject("Child", branch);
    const member = await team.addMember("Lead", "lead");
    await team.grant(member, child);
    expect((await as(member, `/api/projects/${branch}`)).status).toBe(404);
  });

  it("a lead sees their own branches, and the people list for them includes the lead", async () => {
    const team = await makeTeam();
    const branch = await team.addProject("Branch");
    const child = await team.addProject("Child", branch);
    const lead = await team.addMember("Lead", "lead");
    const member = await team.addMember("Plain member", "member");
    await team.own(lead, branch);
    await team.own(member, team.projectB);
    expect((await as(lead, `/api/projects/${child}`)).status).toBe(200);
    expect((await as(lead, `/api/projects/${team.projectA}`)).status).toBe(404);
    // Being named owner gives a member nothing: only leads have own branches.
    expect((await as(member, `/api/projects/${team.projectB}`)).status).toBe(404);
    const people = await loadPeopleWhoCanSee(db(), team.teamId, child);
    expect(people.map((p) => p.id)).toContain(lead);
    expect(people.map((p) => p.id)).not.toContain(member);
    expect(
      (await loadPeopleWhoCanSee(db(), team.teamId, team.projectA)).map((p) => p.id),
    ).not.toContain(lead);
  });

  it("admins see every project in their team", async () => {
    const team = await makeTeam();
    expect((await as(team.adminId, `/api/projects/${team.projectB}`)).status).toBe(200);
  });

  it("an archived project is gone, even for an admin", async () => {
    const team = await makeTeam();
    await db()
      .update(projects)
      .set({ archivedAt: Date.now() })
      .where(eq(projects.id, team.projectA));
    expect((await as(team.adminId, `/api/projects/${team.projectA}`)).status).toBe(404);
    expect((await as(team.internId, `/api/projects/${team.projectA}`)).status).toBe(404);
  });

  it("an archived task is gone", async () => {
    const team = await makeTeam();
    const id = await addTask(team.teamId, team.projectA, team.adminId);
    await db().update(tasks).set({ archivedAt: Date.now() }).where(eq(tasks.id, id));
    expect((await as(team.adminId, `/api/tasks/${id}`)).status).toBe(404);
  });

  it("strange ids are a plain 404", async () => {
    const team = await makeTeam();
    for (const id of ["a%20b", "'%20OR%201=1", "x".repeat(65)]) {
      expect((await as(team.adminId, `/api/tasks/${id}`)).status).toBe(404);
      expect((await as(team.adminId, `/api/projects/${id}`)).status).toBe(404);
    }
  });
});
