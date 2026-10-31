import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { teams } from "../src/db/schema";
import { as, call, db, makeTeam } from "./helpers";

const poll = async (who: string, since?: number) => {
  const res = await as(who, `/api/changes${since === undefined ? "" : `?since=${since}`}`);
  expect(res.status).toBe(200);
  return (await res.json()) as { changed: boolean; now: number };
};

const setChangedAt = (teamId: string, changedAt: number) =>
  db().update(teams).set({ changedAt }).where(eq(teams.id, teamId));

describe("GET /api/changes", () => {
  it("says what changed since the time given", async () => {
    const team = await makeTeam();
    await setChangedAt(team.teamId, 5000);
    expect((await poll(team.adminId, 4999)).changed).toBe(true);
    expect((await poll(team.adminId, 5001)).changed).toBe(false);
  });

  it("counts a change in the same millisecond as changed, so it can't be missed", async () => {
    const team = await makeTeam();
    await setChangedAt(team.teamId, 5000);
    expect((await poll(team.adminId, 5000)).changed).toBe(true);
  });

  it("the first poll has nothing to compare with, and returns the time to use next", async () => {
    const team = await makeTeam();
    const before = Date.now();
    const first = await poll(team.adminId);
    expect(first.changed).toBe(false);
    expect(first.now).toBeGreaterThanOrEqual(before);
  });

  it("sees a real write from someone else on the team, and only then", async () => {
    const team = await makeTeam();
    const { now } = await poll(team.internId);
    // A later `since`, because a write in the same millisecond also counts.
    expect((await poll(team.internId, now + 1)).changed).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const made = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "T" },
    });
    expect(made.status).toBe(201);
    expect((await poll(team.internId, now + 1)).changed).toBe(true);
  });

  it("isn't affected by another team", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const { now } = await poll(team.adminId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await as(other.adminId, "/api/tasks", { body: { projectId: other.projectA, title: "T" } });
    expect((await poll(team.adminId, now + 1)).changed).toBe(false);
  });

  it.each(["?since=soon", "?since=-1", "?since=1&x=2"])("rejects %s", async (query) => {
    const team = await makeTeam();
    expect((await as(team.adminId, `/api/changes${query}`)).status).toBe(400);
  });

  it("needs a session", async () => {
    expect((await call("/api/changes?since=1")).status).toBe(401);
  });
});
