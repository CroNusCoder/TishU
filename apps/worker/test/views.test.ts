import {
  type ListTasksResponse,
  MAX_VIEWS,
  type SavedView,
  type ViewsResponse,
} from "@tishu/shared";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { savedViews } from "../src/db/schema";
import { liveChangeFor } from "../src/live/announce";
import { as, db, errorBody, makeTeam } from "./helpers";

async function save(who: string, body: Record<string, unknown>) {
  return as(who, "/api/views", { body: { layout: "board", filters: {}, ...body } });
}

async function saved(who: string, body: Record<string, unknown>) {
  const res = await save(who, body);
  expect(res.status).toBe(201);
  return (await res.json()) as SavedView;
}

async function list(who: string) {
  const res = await as(who, "/api/views");
  expect(res.status).toBe(200);
  return ((await res.json()) as ViewsResponse).views;
}

describe("saved views (step 3.10)", () => {
  it("keeps a member's view to themselves", async () => {
    const team = await makeTeam();
    const view = await saved(team.internId, {
      name: "Mine overdue",
      filters: { projectId: team.projectA, personId: team.internId, due: "overdue" },
      layout: "list",
    });
    expect(view).toMatchObject({
      name: "Mine overdue",
      layout: "list",
      shared: false,
      mine: true,
      canEdit: true,
      ownerName: "Intern",
    });
    expect((await list(team.internId)).map((v) => v.id)).toEqual([view.id]);
    // Not even the owner sees someone's personal view.
    expect(await list(team.adminId)).toEqual([]);
    for (const [method, body] of [
      ["PATCH", { name: "Taken" }],
      ["DELETE", undefined],
    ] as const) {
      const res = await as(team.adminId, `/api/views/${view.id}`, { method, body });
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual(errorBody("not_found"));
    }
  });

  it("lets owners, admins and leads share a view, which others see but can't change", async () => {
    const team = await makeTeam();
    const refused = await save(team.internId, { name: "For all", shared: true });
    expect(refused.status).toBe(403);
    const mine = await saved(team.internId, { name: "Mine" });
    expect(
      (
        await as(team.internId, `/api/views/${mine.id}`, {
          method: "PATCH",
          body: { shared: true },
        })
      ).status,
    ).toBe(403);

    const shared = await saved(team.memberId, { name: "Team board", shared: true });
    const seen = (await list(team.internId)).find((v) => v.id === shared.id);
    expect(seen).toMatchObject({ shared: true, mine: false, canEdit: false, ownerName: "Member" });
    const patch = await as(team.internId, `/api/views/${shared.id}`, {
      method: "PATCH",
      body: { name: "Mine now" },
    });
    expect(patch.status).toBe(403);
    expect((await as(team.internId, `/api/views/${shared.id}`, { method: "DELETE" })).status).toBe(
      403,
    );

    // An owner can tidy it; taking it back to its maker hides it from everyone else.
    expect((await list(team.adminId)).find((v) => v.id === shared.id)?.canEdit).toBe(true);
    const unshared = await as(team.adminId, `/api/views/${shared.id}`, {
      method: "PATCH",
      body: { shared: false },
    });
    expect(unshared.status).toBe(200);
    expect((await list(team.internId)).some((v) => v.id === shared.id)).toBe(false);
    expect((await list(team.memberId)).find((v) => v.id === shared.id)?.shared).toBe(false);
  });

  it("refuses filters naming what the saver can't see, and anything from another team", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const outsider = await other.addMember("Outsider", "member");
    const cases = [
      { projectId: team.projectB },
      { projectId: other.projectA },
      { personId: outsider },
      { skillId: ulid() },
    ];
    for (const filters of cases) {
      const res = await save(team.internId, { name: "Peek", filters });
      expect(res.status).toBe(404);
    }
    expect((await save(team.internId, { name: "Bad", filters: { status: "lost" } })).status).toBe(
      400,
    );
    expect(
      (await save(team.internId, { name: "Nobody", filters: { personId: "nobody" } })).status,
    ).toBe(201);

    const theirs = await saved(other.adminId, { name: "Theirs", shared: true });
    expect(await list(team.adminId)).toEqual([]);
    expect(
      (await as(team.adminId, `/api/views/${theirs.id}`, { method: "PATCH", body: { name: "x" } }))
        .status,
    ).toBe(404);
  });

  it("keeps up to 50 views each", async () => {
    const team = await makeTeam();
    const now = Date.now();
    // D1 takes 100 values a statement, so ten rows at a time.
    for (let start = 0; start < MAX_VIEWS; start += 10) {
      await db()
        .insert(savedViews)
        .values(
          Array.from({ length: 10 }, (_, i) => ({
            id: ulid(),
            teamId: team.teamId,
            memberId: team.internId,
            name: `View ${start + i}`,
            filters: {},
            layout: "board" as const,
            createdAt: now,
            updatedAt: now,
          })),
        );
    }
    const res = await save(team.internId, { name: "One more" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("too_many_views"));
    expect((await save(team.memberId, { name: "Someone else's" })).status).toBe(201);
  });

  it("reads stored filters that no longer fit as no filter", async () => {
    const team = await makeTeam();
    const now = Date.now();
    await db()
      .insert(savedViews)
      .values({
        id: ulid(),
        teamId: team.teamId,
        memberId: team.internId,
        name: "Old",
        filters: { status: "archived", projectId: team.projectA, script: "<x>" },
        layout: "list",
        createdAt: now,
        updatedAt: now,
      });
    expect((await list(team.internId))[0]?.filters).toEqual({ projectId: team.projectA });
  });

  it("filters the task list by skill, inside the team only", async () => {
    const team = await makeTeam();
    const tagged = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Logo", skills: [{ name: "Design" }] },
    });
    const { id } = (await tagged.json()) as { id: string };
    await as(team.adminId, "/api/tasks", { body: { projectId: team.projectA, title: "Ledger" } });
    const skills = (await (await as(team.adminId, "/api/skills")).json()) as {
      skills: { id: string; name: string }[];
    };
    const design = skills.skills.find((s) => s.name === "Design")?.id ?? "";
    const res = await as(team.internId, `/api/tasks?skillId=${design}`);
    expect(((await res.json()) as ListTasksResponse).tasks.map((t) => t.id)).toEqual([id]);

    const other = await makeTeam("Other");
    const theirs = await as(other.adminId, `/api/tasks?skillId=${design}`);
    expect(((await theirs.json()) as ListTasksResponse).tasks).toEqual([]);
  });

  it("tells nobody else when a view changes", () => {
    expect(liveChangeFor("/api/views/01JABCDEFGHJKMNPQRSTVWXYZ0").event).toBeNull();
  });
});
