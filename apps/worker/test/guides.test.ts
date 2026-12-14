import {
  GUIDE_BODY_MAX_BYTES,
  type GuideDetail,
  type ListGuidesResponse,
  type TaskDetail,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, teams } from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

async function addGuide(who: string, projectId: string | null, title = "G", body = "Step one") {
  const res = await as(who, "/api/guides", { body: { projectId, title, body } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function addTask(who: string, projectId: string, extra: Record<string, unknown> = {}) {
  const res = await as(who, "/api/tasks", { body: { projectId, title: "T", ...extra } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const taskGuides = async (who: string, taskId: string) => {
  const res = await as(who, `/api/tasks/${taskId}`);
  expect(res.status).toBe(200);
  const task = (await res.json()) as TaskDetail;
  return task.guides.map((g) => [g.title, g.source, g.fromProjectName]);
};

const detail = async (who: string, id: string) => {
  const res = await as(who, `/api/guides/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as GuideDetail;
};

const edit = (who: string, id: string, body: unknown) =>
  as(who, `/api/guides/${id}`, { method: "PATCH", body });

const pick = (who: string, taskId: string, guideIds: string[]) =>
  as(who, `/api/tasks/${taskId}/guides`, { method: "PUT", body: { guideIds } });

/** Project A, with Child under it and Grandchild under that. The intern can see all three through A. */
async function tree(team: Team) {
  const child = await team.addProject("Child", team.projectA);
  const grandchild = await team.addProject("Grandchild", child);
  return { child, grandchild };
}

describe("resolving the guide for a task", () => {
  it("shows nothing when there is no guide anywhere", async () => {
    const team = await makeTeam();
    const task = await addTask(team.adminId, team.projectA);
    expect(await taskGuides(team.adminId, task)).toEqual([]);
  });

  it("uses the task's project's guides, sorted by title", async () => {
    const team = await makeTeam();
    await addGuide(team.adminId, team.projectA, "Zeta");
    await addGuide(team.adminId, team.projectA, "Alpha");
    const task = await addTask(team.adminId, team.projectA);
    expect(await taskGuides(team.internId, task)).toEqual([
      ["Alpha", "project", null],
      ["Zeta", "project", null],
    ]);
  });

  it("falls back to the nearest project above that has a guide, and says where it came from", async () => {
    const team = await makeTeam();
    const { child, grandchild } = await tree(team);
    await addGuide(team.adminId, team.projectA, "Top");
    const task = await addTask(team.adminId, grandchild);
    expect(await taskGuides(team.internId, task)).toEqual([["Top", "inherited", "Project A"]]);

    await addGuide(team.adminId, child, "Middle");
    expect(await taskGuides(team.internId, task)).toEqual([["Middle", "inherited", "Child"]]);

    await addGuide(team.adminId, grandchild, "Own");
    expect(await taskGuides(team.internId, task)).toEqual([["Own", "project", null]]);
  });

  it("picked guides win over the project's, from anywhere they can read", async () => {
    const team = await makeTeam();
    const { grandchild } = await tree(team);
    await addGuide(team.adminId, grandchild, "Project's own");
    const teamGuide = await addGuide(team.adminId, null, "Team-wide");
    const other = await addGuide(team.adminId, team.projectB, "From B");
    const task = await addTask(team.adminId, grandchild, { guideIds: [other, teamGuide] });
    expect(await taskGuides(team.adminId, task)).toEqual([
      ["From B", "linked", null],
      ["Team-wide", "linked", null],
    ]);
    // A picked guide is shared with whoever can see the task, even from a project they can't open.
    expect(await taskGuides(team.internId, task)).toEqual([
      ["From B", "linked", null],
      ["Team-wide", "linked", null],
    ]);
    expect((await as(team.internId, `/api/guides/${other}`)).status).toBe(404);

    expect((await pick(team.adminId, task, [])).status).toBe(200);
    expect(await taskGuides(team.adminId, task)).toEqual([["Project's own", "project", null]]);
  });

  it("never falls back to the team's guides", async () => {
    const team = await makeTeam();
    await addGuide(team.adminId, null, "Team-wide");
    const task = await addTask(team.adminId, team.projectA);
    expect(await taskGuides(team.adminId, task)).toEqual([]);
  });

  it("does not climb past a project the viewer can't see", async () => {
    const team = await makeTeam();
    const { child, grandchild } = await tree(team);
    await addGuide(team.adminId, team.projectA, "Top secret");
    const viewer = await team.addMember("Viewer", "member");
    await team.grant(viewer, child);
    const task = await addTask(team.adminId, grandchild);
    expect(await taskGuides(team.adminId, task)).toEqual([
      ["Top secret", "inherited", "Project A"],
    ]);
    expect(await taskGuides(viewer, task)).toEqual([]);
  });

  it("leaves archived guides out, picked or not", async () => {
    const team = await makeTeam();
    const old = await addGuide(team.adminId, team.projectA, "Old");
    const task = await addTask(team.adminId, team.projectA, { guideIds: [old] });
    expect(await taskGuides(team.adminId, task)).toEqual([["Old", "linked", null]]);
    await as(team.adminId, `/api/guides/${old}/archive`, { body: {} });
    expect(await taskGuides(team.adminId, task)).toEqual([]);
    const res = await as(team.adminId, `/api/tasks/${task}`);
    expect(((await res.json()) as TaskDetail).guideIds).toEqual([]);
  });
});

describe("versions", () => {
  it("each save of new text is a new version; the same text or a new title isn't", async () => {
    const team = await makeTeam();
    const id = await addGuide(team.adminId, team.projectA, "G", "v1");
    expect(await (await edit(team.adminId, id, { body: "v2" })).json()).toEqual({ version: 2 });
    expect(await (await edit(team.adminId, id, { body: "v2" })).json()).toEqual({ version: 2 });
    expect(await (await edit(team.adminId, id, { title: "Renamed" })).json()).toEqual({
      version: 2,
    });
    const guide = await detail(team.adminId, id);
    expect([guide.title, guide.body, guide.version]).toEqual(["Renamed", "v2", 2]);
    expect(guide.versions.map((v) => v.version)).toEqual([2, 1]);
    const old = await as(team.adminId, `/api/guides/${id}/versions/1`);
    expect(await old.json()).toEqual({ version: 1, body: "v1" });
  });

  it("restoring copies the old text into a new version", async () => {
    const team = await makeTeam();
    const id = await addGuide(team.adminId, team.projectA, "G", "first");
    await edit(team.adminId, id, { body: "second" });
    const res = await as(team.adminId, `/api/guides/${id}/restore`, { body: { version: 1 } });
    expect(await res.json()).toEqual({ version: 3 });
    const guide = await detail(team.adminId, id);
    expect([guide.body, guide.versions.map((v) => v.version)]).toEqual(["first", [3, 2, 1]]);
    // The current version and one that doesn't exist can't be restored.
    expect(
      (await as(team.adminId, `/api/guides/${id}/restore`, { body: { version: 3 } })).status,
    ).toBe(400);
    expect(
      (await as(team.adminId, `/api/guides/${id}/restore`, { body: { version: 9 } })).status,
    ).toBe(404);
  });

  it("refuses new text written over a version someone else already replaced", async () => {
    const team = await makeTeam();
    const id = await addGuide(team.adminId, team.projectA, "G", "v1");
    // Two saves start from version 1: the second must not overwrite the first.
    const [a, b] = await Promise.all([
      edit(team.adminId, id, { body: "from A" }),
      edit(team.adminId, id, { body: "from B" }),
    ]);
    const statuses = [a.status, b.status].sort();
    const guide = await detail(team.adminId, id);
    if (statuses[0] === 200 && statuses[1] === 200) {
      // The two ran one after the other, so each saw the version before it.
      expect(guide.version).toBe(3);
    } else {
      expect(statuses).toEqual([200, 409]);
      expect(guide.version).toBe(2);
    }
    expect(guide.versions).toHaveLength(guide.version);
  });

  it("keeps audit rows for each change", async () => {
    const team = await makeTeam();
    const id = await addGuide(team.adminId, team.projectA);
    await edit(team.adminId, id, { body: "new" });
    await as(team.adminId, `/api/guides/${id}/restore`, { body: { version: 1 } });
    await as(team.adminId, `/api/guides/${id}/archive`, { body: {} });
    const rows = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.targetId, id)));
    expect(rows.map((r) => r.action).sort()).toEqual([
      "guide.archived",
      "guide.created",
      "guide.restored",
      "guide.updated",
    ]);
  });
});

describe("who can read and write guides", () => {
  it("a member without access to a project can't read its guide, or learn it exists", async () => {
    const team = await makeTeam();
    const id = await addGuide(team.adminId, team.projectB, "Secret");
    expect((await as(team.internId, `/api/guides/${id}`)).status).toBe(404);
    expect((await as(team.internId, `/api/guides/${id}/versions/1`)).status).toBe(404);
    expect((await edit(team.internId, id, { body: "x" })).status).toBe(404);
    expect((await as(team.internId, `/api/guides?projectId=${team.projectB}`)).status).toBe(404);
    const res = await as(team.internId, "/api/guides");
    expect(((await res.json()) as ListGuidesResponse).guides).toEqual([]);
  });

  it("lists what they can read, and where they may add one", async () => {
    const team = await makeTeam();
    await addGuide(team.adminId, team.projectA, "In A");
    await addGuide(team.adminId, team.projectB, "In B");
    await addGuide(team.adminId, null, "Team-wide");
    const res = await as(team.internId, "/api/guides");
    const body = (await res.json()) as ListGuidesResponse;
    expect(body.guides.map((g) => [g.title, g.projectName])).toEqual([
      ["In A", "Project A"],
      ["Team-wide", null],
    ]);
    expect(body.canCreate).toEqual({ team: false, projectIds: [] });

    const team2 = await (await as(team.internId, "/api/guides?projectId=team")).json();
    expect((team2 as ListGuidesResponse).guides.map((g) => g.title)).toEqual(["Team-wide"]);
  });

  it("members can read but only write when the team allows it", async () => {
    const team = await makeTeam();
    const id = await addGuide(team.adminId, team.projectA);
    expect((await detail(team.internId, id)).can.edit).toBe(false);
    expect((await edit(team.internId, id, { body: "x" })).status).toBe(403);
    expect(
      (
        await as(team.internId, "/api/guides", {
          body: { projectId: team.projectA, title: "M", body: "b" },
        })
      ).status,
    ).toBe(403);

    await db().update(teams).set({ membersCanWriteGuides: true }).where(eq(teams.id, team.teamId));
    expect((await detail(team.internId, id)).can.edit).toBe(true);
    expect((await edit(team.internId, id, { body: "x" })).status).toBe(200);
    // Still not a project they can't see, and still not a team guide unless allowed.
    expect(
      (
        await as(team.internId, "/api/guides", {
          body: { projectId: team.projectB, title: "M", body: "b" },
        })
      ).status,
    ).toBe(404);
  });

  it("a lead writes guides in their own branch, not team guides or other branches", async () => {
    const team = await makeTeam();
    await team.own(team.memberId, team.projectA);
    expect((await addGuide(team.memberId, team.projectA)).length).toBeGreaterThan(0);
    const res = await as(team.memberId, "/api/guides", {
      body: { projectId: null, title: "T", body: "b" },
    });
    expect(res.status).toBe(403);
    const list = (await (await as(team.memberId, "/api/guides")).json()) as ListGuidesResponse;
    expect(list.canCreate.team).toBe(false);
    expect(list.canCreate.projectIds).toContain(team.projectA);
  });

  it("moving a guide needs the right to write where it goes", async () => {
    const team = await makeTeam();
    await team.own(team.memberId, team.projectA);
    const id = await addGuide(team.memberId, team.projectA);
    // The lead can't see Project B at all.
    expect((await edit(team.memberId, id, { projectId: team.projectB })).status).toBe(404);
    expect((await edit(team.memberId, id, { projectId: null })).status).toBe(403);
    expect((await edit(team.adminId, id, { projectId: team.projectB })).status).toBe(200);
    expect((await detail(team.adminId, id)).projectName).toBe("Project B");
  });

  it("guests read nothing in the library, team guides included", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    const teamGuide = await addGuide(team.adminId, null);
    expect((await as(guest, `/api/guides/${teamGuide}`)).status).toBe(404);
  });

  it("another team's guide is a 404, even by id", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const id = await addGuide(other.adminId, other.projectA);
    expect((await as(team.adminId, `/api/guides/${id}`)).status).toBe(404);
    expect((await edit(team.adminId, id, { body: "x" })).status).toBe(404);
    const task = await addTask(team.adminId, team.projectA);
    expect((await pick(team.adminId, task, [id])).status).toBe(400);
    expect(
      (
        await as(team.adminId, "/api/tasks", {
          body: { projectId: team.projectA, title: "T", guideIds: [id] },
        })
      ).status,
    ).toBe(400);
  });
});

describe("picking guides for a task", () => {
  it("needs the right to edit the task and to read each guide", async () => {
    const team = await makeTeam();
    const inA = await addGuide(team.adminId, team.projectA, "In A");
    const inB = await addGuide(team.adminId, team.projectB, "In B");
    const own = await addTask(team.internId, team.projectA);
    expect((await pick(team.internId, own, [inA])).status).toBe(200);
    // A guide they can't read is refused the same way as one that doesn't exist.
    expect((await pick(team.internId, own, [inB])).status).toBe(400);
    // A task they can see but not edit.
    const admins = await addTask(team.adminId, team.projectA, { assigneeId: team.adminId });
    expect((await pick(team.internId, admins, [inA])).status).toBe(403);
  });

  it("keeps a guide someone else shared when another person edits the picks", async () => {
    const team = await makeTeam();
    const inB = await addGuide(team.adminId, team.projectB, "From B");
    const inA = await addGuide(team.adminId, team.projectA, "In A");
    const task = await addTask(team.internId, team.projectA);
    expect((await pick(team.adminId, task, [inB])).status).toBe(200);
    // The intern can't read the guide from Project B, but can keep it while adding one.
    expect((await pick(team.internId, task, [inB, inA])).status).toBe(200);
    expect(await taskGuides(team.internId, task)).toEqual([
      ["From B", "linked", null],
      ["In A", "linked", null],
    ]);
    // Once dropped, it can't be put back by someone who can't read it.
    expect((await pick(team.internId, task, [inA])).status).toBe(200);
    expect((await pick(team.internId, task, [inA, inB])).status).toBe(400);
  });

  it("allows up to 10, ignores repeats, and replaces the whole set", async () => {
    const team = await makeTeam();
    const ids = await Promise.all(
      Array.from({ length: 11 }, (_, i) => addGuide(team.adminId, team.projectA, `G${i}`)),
    );
    const task = await addTask(team.adminId, team.projectA);
    expect((await pick(team.adminId, task, ids)).status).toBe(400);
    const first = ids[0] ?? "";
    const res = await pick(team.adminId, task, [first, first]);
    expect(await res.json()).toEqual({ guideIds: [first] });
    expect((await pick(team.adminId, task, ids.slice(1, 3))).status).toBe(200);
    const detailRes = await as(team.adminId, `/api/tasks/${task}`);
    expect(((await detailRes.json()) as TaskDetail).guideIds.sort()).toEqual(
      ids.slice(1, 3).sort(),
    );
  });

  it("counts only open tasks they can see as using the guide", async () => {
    const team = await makeTeam();
    const id = await addGuide(team.adminId, null, "Team-wide");
    await addTask(team.adminId, team.projectA, { guideIds: [id] });
    await addTask(team.adminId, team.projectB, { guideIds: [id] });
    expect((await detail(team.adminId, id)).usedInTasks).toBe(2);
    expect((await detail(team.internId, id)).usedInTasks).toBe(1);
  });
});

describe("the body limit", () => {
  it("takes 100 KB and refuses a byte more, counted in UTF-8", async () => {
    const team = await makeTeam();
    const ok = await as(team.adminId, "/api/guides", {
      body: { projectId: team.projectA, title: "Big", body: "a".repeat(GUIDE_BODY_MAX_BYTES) },
    });
    expect(ok.status).toBe(201);
    const over = await as(team.adminId, "/api/guides", {
      body: { projectId: team.projectA, title: "Big", body: "a".repeat(GUIDE_BODY_MAX_BYTES + 1) },
    });
    expect(over.status).toBe(400);
    // "é" is two bytes: half the limit in characters is the whole limit in bytes.
    const wide = await as(team.adminId, "/api/guides", {
      body: {
        projectId: team.projectA,
        title: "Wide",
        body: "é".repeat(GUIDE_BODY_MAX_BYTES / 2 + 1),
      },
    });
    expect(wide.status).toBe(400);
  });
});
