import { type PaletteResponse } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { projects } from "../src/db/schema";
import { as, db, errorBody, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

async function task(team: Team, projectId: string, title: string) {
  const res = await as(team.adminId, "/api/tasks", { body: { projectId, title } });
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; key: string };
}

async function guide(team: Team, projectId: string | null, title: string) {
  const res = await as(team.adminId, "/api/guides", {
    body: { projectId, title, body: "How we do it." },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function look(who: string, q: string) {
  const res = await as(who, `/api/palette?q=${encodeURIComponent(q)}`);
  expect(res.status).toBe(200);
  return (await res.json()) as PaletteResponse;
}

describe("the command palette (step 3.10)", () => {
  it("finds only tasks, projects and guides the member may open", async () => {
    const team = await makeTeam();
    const seen = await task(team, team.projectA, "Payroll export for March");
    const hidden = await task(team, team.projectB, "Payroll audit notes");
    await guide(team, team.projectA, "Payroll basics");
    await guide(team, team.projectB, "Payroll secrets");
    await guide(team, null, "Payroll for everyone");

    const intern = await look(team.internId, "payroll");
    expect(intern.tasks.map((t) => t.id)).toEqual([seen.id]);
    expect(intern.tasks[0]).toMatchObject({ key: seen.key, projectName: "Project A" });
    expect(intern.guides.map((g) => g.title).sort()).toEqual([
      "Payroll basics",
      "Payroll for everyone",
    ]);

    const owner = await look(team.adminId, "payroll");
    expect(owner.tasks.map((t) => t.id).sort()).toEqual([seen.id, hidden.id].sort());
    expect(owner.guides).toHaveLength(3);

    expect((await look(team.internId, "project")).projects).toEqual([
      { id: team.projectA, name: "Project A" },
    ]);
    expect((await look(team.adminId, "project")).projects.map((p) => p.name)).toEqual([
      "Project A",
      "Project B",
    ]);
  });

  it("jumps to a task by its key only when the member may open it", async () => {
    const team = await makeTeam();
    const seen = await task(team, team.projectA, "Seen");
    const hidden = await task(team, team.projectB, "Hidden");
    expect((await look(team.internId, seen.key.toLowerCase())).jump).toEqual({
      id: seen.id,
      key: seen.key,
      title: "Seen",
    });
    expect((await look(team.internId, hidden.key)).jump).toBeNull();
    expect((await look(team.adminId, hidden.key)).jump?.id).toBe(hidden.id);
  });

  it("never shows another team's tasks, projects, people or guides", async () => {
    const team = await makeTeam("Ours");
    const other = await makeTeam("Theirs");
    await other.addProject("Zebra launch");
    await other.addMember("Zelda Outsider", "member");
    await task(other, other.projectA, "Zebra crossing");
    await guide(other, null, "Zebra handbook");
    const found = await look(team.adminId, "zebra");
    expect(found).toEqual({ jump: null, tasks: [], projects: [], people: [], guides: [] });
    expect((await look(team.adminId, "zelda")).people).toEqual([]);
  });

  it("lists people for the team, but none for guests, and leaves out those who left", async () => {
    const team = await makeTeam();
    await team.addMember("Asha Rao", "member");
    await team.addMember("Asha Left", "member", "revoked");
    const guestId = await team.addMember("Guest Person", "guest");
    await team.grant(guestId, team.projectA);
    expect((await look(team.internId, "asha")).people.map((p) => p.name)).toEqual(["Asha Rao"]);
    const guest = await look(guestId, "asha");
    expect(guest.people).toEqual([]);
    expect((await look(guestId, "project")).projects.map((p) => p.name)).toEqual(["Project A"]);
  });

  it("takes LIKE wildcards literally, and leaves out archived projects", async () => {
    const team = await makeTeam();
    const archived = await team.addProject("Old Project");
    await db().update(projects).set({ archivedAt: Date.now() }).where(eq(projects.id, archived));
    expect((await look(team.adminId, "%")).projects).toEqual([]);
    expect((await look(team.adminId, "_")).projects).toEqual([]);
    expect((await look(team.adminId, "old")).projects).toEqual([]);
  });

  it("needs something typed, and limits how often each person asks", async () => {
    const team = await makeTeam();
    const empty = await as(team.adminId, "/api/palette?q=%20");
    expect(empty.status).toBe(400);
    // The limit counts in one-minute windows; the clock is held at a window's start so a slow run can't cross into
    // the next one halfway through and start counting afresh.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Math.floor(Date.now() / 60_000) * 60_000 + 1_000);
    try {
      for (let i = 0; i < 120; i += 1) {
        expect((await as(team.internId, "/api/palette?q=a")).status).toBe(200);
      }
      const over = await as(team.internId, "/api/palette?q=a");
      expect(over.status).toBe(429);
      expect(await over.json()).toEqual(errorBody("too_many_searches"));
      // Someone else isn't held up.
      expect((await as(team.adminId, "/api/palette?q=a")).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
