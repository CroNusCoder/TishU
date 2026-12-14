import { type ProjectNode, projectTreeResponseSchema } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { projects, tasks, teams } from "../src/db/schema";
import { as, call, db, errorBody, makeTeam } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
type Team = Awaited<ReturnType<typeof makeTeam>>;

async function addTask(
  team: Team,
  projectId: string,
  fields: {
    status?: "todo" | "doing" | "done";
    dueAt?: number | null;
    archivedAt?: number;
    assigneeId?: string;
    title?: string;
  } = {},
) {
  const now = Date.now();
  const id = ulid();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      projectId,
      title: "T",
      createdBy: team.adminId,
      createdAt: now,
      updatedAt: now,
      ...fields,
    });
  return id;
}

async function treeFor(memberId: string) {
  const res = await as(memberId, "/api/projects/tree");
  expect(res.status).toBe(200);
  return projectTreeResponseSchema.parse(await res.json()).roots;
}

function find(nodes: ProjectNode[], id: string): ProjectNode | undefined {
  for (const node of nodes) {
    const found = node.id === id ? node : find(node.children, id);
    if (found) return found;
  }
  return undefined;
}

/** root > labs > (coding, electronics); plus website under root. */
async function makeTree() {
  const team = await makeTeam();
  const root = await team.addProject("KovaanOS");
  const labs = await team.addProject("Labs", root);
  const coding = await team.addProject("Coding Lab", labs);
  const electronics = await team.addProject("Electronics Lab", labs);
  const website = await team.addProject("Website", root);
  return { team, root, labs, coding, electronics, website };
}

describe("GET /api/projects/tree", () => {
  it("nests projects under their parents", async () => {
    const { team, root, labs, coding, electronics, website } = await makeTree();
    const roots = await treeFor(team.adminId);
    const top = find(roots, root);
    expect(top?.parentId).toBeNull();
    expect(top?.children.map((c) => c.id).sort()).toEqual([labs, website].sort());
    expect(
      find(roots, labs)
        ?.children.map((c) => c.id)
        .sort(),
    ).toEqual([coding, electronics].sort());
  });

  it("counts open, overdue and done tasks on a leaf", async () => {
    const { team, coding } = await makeTree();
    const now = Date.now();
    await addTask(team, coding, { status: "todo", dueAt: now + DAY });
    await addTask(team, coding, { status: "doing", dueAt: now - DAY });
    await addTask(team, coding, { status: "todo", dueAt: null });
    await addTask(team, coding, { status: "done", dueAt: now - DAY });
    expect(find(await treeFor(team.adminId), coding)).toMatchObject({
      open: 3,
      overdue: 1,
      done: 1,
    });
  });

  it("rolls counts up through every branch", async () => {
    const { team, root, labs, coding, electronics, website } = await makeTree();
    const now = Date.now();
    await addTask(team, coding, { status: "todo", dueAt: now - DAY });
    await addTask(team, electronics, { status: "doing" });
    await addTask(team, electronics, { status: "done" });
    await addTask(team, website, { status: "todo" });
    await addTask(team, labs, { status: "todo" });
    const roots = await treeFor(team.adminId);
    expect(find(roots, coding)).toMatchObject({ open: 1, overdue: 1, done: 0 });
    expect(find(roots, electronics)).toMatchObject({ open: 1, overdue: 0, done: 1 });
    expect(find(roots, labs)).toMatchObject({ open: 3, overdue: 1, done: 1 });
    expect(find(roots, root)).toMatchObject({ open: 4, overdue: 1, done: 1 });
  });

  it("leaves out archived tasks and archived projects", async () => {
    const { team, labs, coding, electronics } = await makeTree();
    await addTask(team, coding, { status: "todo", archivedAt: Date.now() });
    await addTask(team, electronics, { status: "todo" });
    await db().update(projects).set({ archivedAt: Date.now() }).where(eq(projects.id, electronics));
    const roots = await treeFor(team.adminId);
    expect(find(roots, electronics)).toBeUndefined();
    expect(find(roots, coding)).toMatchObject({ open: 0 });
    expect(find(roots, labs)).toMatchObject({ open: 0 });
  });

  it("gives projects with no tasks zero counts", async () => {
    const { team, website } = await makeTree();
    expect(find(await treeFor(team.adminId), website)).toMatchObject({
      open: 0,
      overdue: 0,
      done: 0,
    });
  });

  it("sorts siblings by sort order", async () => {
    const team = await makeTeam();
    const parent = await team.addProject("Parent");
    const second = await team.addProject("Second", parent);
    const first = await team.addProject("First", parent);
    await db().update(projects).set({ sort: 2 }).where(eq(projects.id, second));
    await db().update(projects).set({ sort: 1 }).where(eq(projects.id, first));
    const node = find(await treeFor(team.adminId), parent);
    expect(node?.children.map((c) => c.name)).toEqual(["First", "Second"]);
  });

  describe("who sees what", () => {
    it("an intern sees the whole tree, with full counts, and can work only in their own project", async () => {
      const { team, root, labs, coding, electronics, website } = await makeTree();
      const intern = await team.addMember("Assigned", "intern");
      await team.grant(intern, coding);
      await addTask(team, coding, { status: "todo" });
      await addTask(team, electronics, { status: "todo" });

      const roots = await treeFor(intern);
      expect(roots.map((r) => r.id)).toContain(root);
      expect(find(roots, labs)).toMatchObject({ parentId: root, open: 2 });
      expect(find(roots, coding)).toMatchObject({ parentId: labs, canContribute: true });
      for (const other of [root, labs, electronics, website]) {
        expect(find(roots, other)?.canContribute, other).toBe(false);
      }
    });

    it("a member given a branch can work in everything under it, and nothing above or beside it", async () => {
      const { team, root, labs, coding, electronics, website } = await makeTree();
      const lead = await team.addMember("Lead", "member");
      await team.grant(lead, labs);
      const roots = await treeFor(lead);
      for (const own of [labs, coding, electronics]) {
        expect(find(roots, own)?.canContribute, own).toBe(true);
      }
      for (const other of [root, website]) {
        expect(find(roots, other)?.canContribute, other).toBe(false);
      }
    });

    it("an admin can work everywhere", async () => {
      const { team, root, coding, website } = await makeTree();
      const roots = await treeFor(team.adminId);
      for (const id of [root, coding, website]) {
        expect(find(roots, id)?.canContribute, id).toBe(true);
      }
    });

    it("access to two projects, one under the other, doesn't double the counts", async () => {
      const { team, labs, coding } = await makeTree();
      const lead = await team.addMember("Lead", "member");
      await team.grant(lead, labs);
      await team.grant(lead, coding);
      await addTask(team, coding);
      const roots = await treeFor(lead);
      expect(find(roots, labs)?.open).toBe(1);
      expect(find(roots, coding)?.open).toBe(1);
    });

    it("someone with no projects still sees the tree, and can't work anywhere", async () => {
      const { team, root, coding } = await makeTree();
      const nobody = await team.addMember("Nobody", "intern");
      const roots = await treeFor(nobody);
      expect(roots.map((r) => r.id)).toContain(root);
      expect(find(roots, coding)?.canContribute).toBe(false);
    });

    it("shows who's on each project, rolled up through the branch", async () => {
      const { team, root, labs, coding, electronics, website } = await makeTree();
      const asha = await team.addMember("Asha", "intern");
      const bilal = await team.addMember("Bilal", "intern");
      await addTask(team, coding, { assigneeId: asha });
      await addTask(team, coding, { assigneeId: asha, status: "done" });
      await addTask(team, electronics, { assigneeId: asha });
      await addTask(team, electronics, { assigneeId: bilal, status: "done" });
      await addTask(team, website);
      await addTask(team, website, { assigneeId: bilal, archivedAt: Date.now() });

      const roots = await treeFor(team.internId);
      expect(find(roots, coding)?.people).toEqual([{ id: asha, name: "Asha", open: 1 }]);
      const everyone = [
        { id: asha, name: "Asha", open: 2 },
        { id: bilal, name: "Bilal", open: 0 },
      ];
      expect(find(roots, labs)?.people).toEqual(everyone);
      expect(find(roots, root)?.people).toEqual(everyone);
      expect(find(roots, website)?.people).toEqual([]);
    });

    it("gives away nothing from inside a task", async () => {
      const { team, electronics } = await makeTree();
      const taskId = await addTask(team, electronics, {
        title: "Secret task title",
        assigneeId: team.internId,
      });
      const text = JSON.stringify(await treeFor(team.memberId));
      expect(text).toContain("Electronics Lab");
      expect(text).not.toContain("Secret task title");
      expect(text).not.toContain(taskId);
    });

    it("seeing a project on the tree doesn't let anyone in", async () => {
      const { team, coding, electronics } = await makeTree();
      const intern = await team.addMember("Assigned", "intern");
      await team.grant(intern, coding);
      const mine = await addTask(team, coding, { title: "Mine", assigneeId: intern });
      const theirs = await addTask(team, electronics, { title: "Theirs" });

      expect(find(await treeFor(intern), electronics)?.canContribute).toBe(false);

      const blocked = [
        await as(intern, `/api/projects/${electronics}`),
        await as(intern, `/api/projects/${electronics}/people`),
        await as(intern, `/api/tasks/${theirs}`),
        await as(intern, `/api/tasks/${theirs}/comments`, { body: { body: "Hello" } }),
        await as(intern, `/api/tasks/${theirs}`, { method: "PATCH", body: { status: "done" } }),
        await as(intern, "/api/tasks", { body: { projectId: electronics, title: "New" } }),
      ];
      for (const res of blocked) expect(res.status).toBe(404);

      const list = JSON.stringify(await (await as(intern, "/api/tasks?scope=everyone")).json());
      expect(list).toContain("Mine");
      expect(list).not.toContain("Theirs");

      // Their own project still works.
      expect((await as(intern, `/api/tasks/${mine}`)).status).toBe(200);
      expect(
        (await as(intern, `/api/tasks/${mine}/comments`, { body: { body: "Hello" } })).status,
      ).toBeLessThan(300);
      expect(
        (await as(intern, `/api/tasks/${mine}`, { method: "PATCH", body: { status: "done" } }))
          .status,
      ).toBe(200);
    });

    it("no team sees another team's projects, counts or people", async () => {
      const a = await makeTree();
      const b = await makeTree();
      const theirs = await b.team.addMember("Other team person", "intern");
      await addTask(b.team, b.coding, { assigneeId: theirs });
      for (const who of [a.team.adminId, a.team.internId]) {
        const roots = await treeFor(who);
        const text = JSON.stringify(roots);
        expect(text).not.toContain(b.coding);
        expect(text).not.toContain("Other team person");
        expect(find(roots, a.coding)?.open).toBe(0);
      }
    });

    it("a bad access row pointing at another team's project gives nothing", async () => {
      const a = await makeTree();
      const b = await makeTree();
      const intern = await a.team.addMember("Crossed", "intern");
      await a.team.grant(intern, b.labs);
      await addTask(b.team, b.coding);
      const roots = await treeFor(intern);
      expect(JSON.stringify(roots)).not.toContain(b.labs);
      expect(find(roots, a.labs)?.canContribute).toBe(false);
    });

    it("needs a session", async () => {
      expect((await call("/api/projects/tree")).status).toBe(401);
    });
  });
});

describe("admin project changes", () => {
  let team: Team;
  beforeEach(async () => {
    team = await makeTeam();
  });
  const stored = async (id: string) =>
    (await db().select().from(projects).where(eq(projects.id, id)))[0];
  const create = (body: Record<string, unknown>, who = team.adminId) =>
    as(who, "/api/projects", { body });
  const patch = (id: string, body: Record<string, unknown>, who = team.adminId) =>
    as(who, `/api/projects/${id}`, { method: "PATCH", body });
  const archive = (id: string, who = team.adminId) =>
    as(who, `/api/projects/${id}/archive`, { body: {} });

  it("adds a project with a name, parent and status, after its siblings", async () => {
    const res = await create({ name: "  New Lab ", parentId: team.projectA, status: "building" });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(await stored(id)).toMatchObject({
      name: "New Lab",
      parentId: team.projectA,
      status: "building",
      teamId: team.teamId,
    });
    const next = (await (await create({ name: "Later" })).json()) as { id: string };
    expect((await stored(next.id))?.sort).toBeGreaterThan((await stored(id))?.sort ?? 0);
  });

  it("defaults to planned, at the top level", async () => {
    const { id } = (await (await create({ name: "New" })).json()) as { id: string };
    expect(await stored(id)).toMatchObject({ status: "planned", parentId: null });
  });

  it("renames, moves, changes status and sort", async () => {
    const res = await patch(team.projectB, {
      name: "Renamed",
      parentId: team.projectA,
      status: "live",
      sort: 7,
    });
    expect(res.status).toBe(200);
    expect(await stored(team.projectB)).toMatchObject({
      name: "Renamed",
      parentId: team.projectA,
      status: "live",
      sort: 7,
    });
  });

  it("moves a project back to the top level", async () => {
    await patch(team.projectB, { parentId: team.projectA });
    await patch(team.projectB, { parentId: null });
    expect((await stored(team.projectB))?.parentId).toBeNull();
  });

  it("changes only what's sent", async () => {
    await patch(team.projectA, { name: "Only the name" });
    expect(await stored(team.projectA)).toMatchObject({
      name: "Only the name",
      status: "planned",
      parentId: null,
    });
  });

  it("refuses a move that would make a loop", async () => {
    const child = await team.addProject("Child", team.projectA);
    const grandchild = await team.addProject("Grandchild", child);
    for (const parentId of [team.projectA, child, grandchild]) {
      const res = await patch(team.projectA, { parentId });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(errorBody("bad_move"));
    }
    expect((await stored(team.projectA))?.parentId).toBeNull();
  });

  it("archives a project and everything under it, and keeps the rows", async () => {
    const child = await team.addProject("Child", team.projectA);
    const grandchild = await team.addProject("Grandchild", child);
    expect((await archive(team.projectA)).status).toBe(200);
    for (const id of [team.projectA, child, grandchild]) {
      expect((await stored(id))?.archivedAt).not.toBeNull();
    }
    expect((await stored(team.projectB))?.archivedAt).toBeNull();
    const roots = await treeFor(team.adminId);
    expect(find(roots, team.projectA)).toBeUndefined();
    expect(find(roots, team.projectB)).toBeDefined();
  });

  it("keeps archived projects out of reach, and off the Add member options", async () => {
    await archive(team.projectA);
    expect((await patch(team.projectA, { name: "X" })).status).toBe(404);
    expect((await archive(team.projectA)).status).toBe(404);
    expect((await create({ name: "Under archived", parentId: team.projectA })).status).toBe(400);
    expect((await patch(team.projectB, { parentId: team.projectA })).status).toBe(400);
    const options = await (await as(team.adminId, "/api/members/options")).text();
    expect(options).not.toContain(team.projectA);
  });

  it("updates teams.changed_at", async () => {
    await db().update(teams).set({ changedAt: 0 }).where(eq(teams.id, team.teamId));
    await create({ name: "New" });
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.changedAt).toBeGreaterThan(0);
  });

  it.each(["memberId", "internId"] as const)("%s gets 403 on all of it", async (role) => {
    const who = team[role];
    expect((await create({ name: "X" }, who)).status).toBe(403);
    expect((await patch(team.projectA, { name: "X" }, who)).status).toBe(403);
    expect((await archive(team.projectA, who)).status).toBe(403);
    expect((await stored(team.projectA))?.name).toBe("Project A");
  });

  it("an admin can't touch another team's project, or use it as a parent", async () => {
    const other = await makeTeam();
    expect((await patch(other.projectA, { name: "Hacked" })).status).toBe(404);
    expect((await archive(other.projectA)).status).toBe(404);
    expect((await create({ name: "X", parentId: other.projectA })).status).toBe(400);
    expect((await patch(team.projectA, { parentId: other.projectA })).status).toBe(400);
    expect((await stored(other.projectA))?.name).toBe("Project A");
    expect((await stored(other.projectA))?.archivedAt).toBeNull();
  });

  it.each([
    [{}],
    [{ name: "" }],
    [{ name: "x".repeat(81) }],
    [{ status: "paused" }],
    [{ sort: -1 }],
    [{ teamId: "other" }],
    [{ archivedAt: 1 }],
  ])("rejects the update %j", async (body) => {
    expect((await patch(team.projectA, body)).status).toBe(400);
  });

  it.each([
    [{}],
    [{ name: "" }],
    [{ name: "X", status: "paused" }],
    [{ name: "X", parentId: "a b" }],
  ])("rejects the new project %j", async (body) => {
    expect((await create(body)).status).toBe(400);
  });
});
