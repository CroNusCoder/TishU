import { type ProjectNode, projectTreeResponseSchema } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, members, projects, tasks, teams } from "../src/db/schema";
import { as, call, db, errorBody, makeTeam } from "./helpers";

const DAY = 24 * 60 * 60 * 1000;
type Team = Awaited<ReturnType<typeof makeTeam>>;

async function addTask(
  team: Team,
  projectId: string,
  fields: {
    status?: "todo" | "doing" | "submitted" | "done";
    dueAt?: number | null;
    updatedAt?: number;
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
    it("a member's map holds only their projects and the branches above them, counting only what's theirs", async () => {
      const { team, root, labs, coding, electronics, website } = await makeTree();
      const intern = await team.addMember("Assigned", "member");
      await team.grant(intern, coding);
      await addTask(team, coding, { status: "todo" });
      await addTask(team, electronics, { status: "todo", dueAt: Date.now() - 3 * DAY });
      await addTask(team, labs, { status: "todo", dueAt: Date.now() - 3 * DAY });

      const roots = await treeFor(intern);
      expect(roots.map((r) => r.id)).toEqual([root]);
      expect(find(roots, labs)).toMatchObject({ parentId: root, open: 1, overdue: 0 });
      expect(find(roots, labs)?.health.level).toBe("green");
      expect(find(roots, coding)).toMatchObject({ parentId: labs, canContribute: true, open: 1 });
      for (const above of [root, labs])
        expect(find(roots, above)?.canContribute, above).toBe(false);
      for (const other of [electronics, website]) expect(find(roots, other), other).toBeUndefined();
    });

    it("a member given a branch can work in everything under it, and nothing above or beside it", async () => {
      const { team, root, labs, coding, electronics, website } = await makeTree();
      const lead = await team.addMember("Lead", "lead");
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
      const lead = await team.addMember("Lead", "lead");
      await team.grant(lead, labs);
      await team.grant(lead, coding);
      await addTask(team, coding);
      const roots = await treeFor(lead);
      expect(find(roots, labs)?.open).toBe(1);
      expect(find(roots, coding)?.open).toBe(1);
    });

    it("a member with no projects has an empty map; a lead with none still sees the tree", async () => {
      const { team, root, coding } = await makeTree();
      const nobody = await team.addMember("Nobody", "member");
      expect(await treeFor(nobody)).toEqual([]);
      const lead = await team.addMember("Lead with nothing", "lead");
      const roots = await treeFor(lead);
      expect(roots.map((r) => r.id)).toContain(root);
      expect(find(roots, coding)?.canContribute).toBe(false);
    });

    it("shows who's on each project, rolled up through the branch", async () => {
      const { team, root, labs, coding, electronics, website } = await makeTree();
      const asha = await team.addMember("Asha", "member");
      const bilal = await team.addMember("Bilal", "member");
      await addTask(team, coding, { assigneeId: asha });
      await addTask(team, coding, { assigneeId: asha, status: "done" });
      await addTask(team, electronics, { assigneeId: asha });
      await addTask(team, electronics, { assigneeId: bilal, status: "done" });
      await addTask(team, website);
      await addTask(team, website, { assigneeId: bilal, archivedAt: Date.now() });

      const roots = await treeFor(team.memberId);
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
      const intern = await team.addMember("Assigned", "lead");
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
      const theirs = await b.team.addMember("Other team person", "member");
      await addTask(b.team, b.coding, { assigneeId: theirs });
      await a.team.grant(a.team.internId, a.coding);
      for (const who of [a.team.adminId, a.team.memberId, a.team.internId]) {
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
      const intern = await a.team.addMember("Crossed", "member");
      await a.team.grant(intern, b.labs);
      await addTask(b.team, b.coding);
      const roots = await treeFor(intern);
      expect(JSON.stringify(roots)).not.toContain(b.labs);
      expect(roots).toEqual([]);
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

  it.each(["memberId", "internId"] as const)("%s gets 404 on all of it", async (role) => {
    const who = team[role];
    expect((await create({ name: "X" }, who)).status).toBe(404);
    expect((await patch(team.projectA, { name: "X" }, who)).status).toBe(404);
    expect((await archive(team.projectA, who)).status).toBe(404);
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

describe("step 1.09: the tree's owners, guests and leads", () => {
  it("each node says who is in charge and whether this person can manage it", async () => {
    const { team, root, labs, coding, website } = await makeTree();
    const lead = await team.addMember("Lead", "lead");
    await team.own(lead, labs);

    const forLead = await treeFor(lead);
    expect(find(forLead, labs)).toMatchObject({ ownerMemberId: lead, canManage: true });
    expect(find(forLead, coding)).toMatchObject({ ownerMemberId: null, canManage: true });
    for (const other of [root, website]) expect(find(forLead, other)?.canManage, other).toBe(false);

    const forAdmin = await treeFor(team.adminId);
    for (const id of [root, labs, coding, website])
      expect(find(forAdmin, id)?.canManage).toBe(true);

    await team.grant(team.internId, coding);
    const forMember = await treeFor(team.internId);
    for (const id of [root, labs, coding]) expect(find(forMember, id)?.canManage).toBe(false);
    expect(find(forMember, website)).toBeUndefined();
  });

  it("a guest sees only the projects they were given and what's under them, as roots, with their counts", async () => {
    const { team, root, labs, coding, electronics, website } = await makeTree();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, labs);
    await addTask(team, coding, { status: "todo" });
    await addTask(team, website, { status: "todo" });

    const roots = await treeFor(guest);
    expect(roots.map((r) => r.id)).toEqual([labs]);
    expect(roots[0]).toMatchObject({ parentId: null, open: 1, canManage: false });
    expect(find(roots, coding)).toBeDefined();
    expect(find(roots, electronics)).toBeDefined();
    expect(find(roots, root)).toBeUndefined();
    expect(find(roots, website)).toBeUndefined();
  });

  it("a guest with nothing given sees an empty tree", async () => {
    const { team } = await makeTree();
    const guest = await team.addMember("Guest", "guest");
    expect(await treeFor(guest)).toEqual([]);
  });
});

describe("step 1.09: a lead edits only under their own branches", () => {
  const setup = async () => {
    const tree = await makeTree();
    const lead = await tree.team.addMember("Lead", "lead");
    await tree.team.own(lead, tree.labs);
    return { ...tree, lead };
  };
  const create = (who: string, body: Record<string, unknown>) => as(who, "/api/projects", { body });
  const patch = (who: string, id: string, body: Record<string, unknown>) =>
    as(who, `/api/projects/${id}`, { method: "PATCH", body });
  const archive = (who: string, id: string) => as(who, `/api/projects/${id}/archive`, { body: {} });
  const stored = async (id: string) =>
    (await db().select().from(projects).where(eq(projects.id, id)))[0];

  it("adds, renames, moves inside and archives within their branch", async () => {
    const { lead, labs, coding, electronics } = await setup();
    const res = await create(lead, { name: "Robotics", parentId: labs, ownerMemberId: lead });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(await stored(id)).toMatchObject({ parentId: labs, ownerMemberId: lead });

    expect((await patch(lead, coding, { name: "Code Lab", status: "live" })).status).toBe(200);
    expect((await patch(lead, electronics, { parentId: coding })).status).toBe(200);
    expect(await stored(electronics)).toMatchObject({ parentId: coding });
    expect((await archive(lead, id)).status).toBe(200);
    expect((await stored(id))?.archivedAt).not.toBeNull();
  });

  it("can't add at the top level or outside their branch", async () => {
    const { lead, root, website } = await setup();
    expect((await create(lead, { name: "Mine" })).status).toBe(404);
    expect((await create(lead, { name: "Mine", parentId: root })).status).toBe(404);
    expect((await create(lead, { name: "Mine", parentId: website })).status).toBe(404);
  });

  it("can't edit, archive or reparent anything outside their branch", async () => {
    const { lead, root, website } = await setup();
    expect((await patch(lead, website, { name: "Taken" })).status).toBe(404);
    expect((await patch(lead, root, { status: "live" })).status).toBe(404);
    expect((await archive(lead, website)).status).toBe(404);
    expect(await stored(website)).toMatchObject({ name: "Website", archivedAt: null });
  });

  it("can't move a project out of their branch, or their branch to the top level", async () => {
    const { lead, labs, coding, root, website } = await setup();
    expect((await patch(lead, coding, { parentId: website })).status).toBe(404);
    expect((await patch(lead, coding, { parentId: null })).status).toBe(404);
    expect((await patch(lead, labs, { parentId: null })).status).toBe(404);
    expect(await stored(coding)).toMatchObject({ parentId: labs });
    expect(await stored(labs)).toMatchObject({ parentId: root });
  });

  it("can't pull a project from elsewhere into their branch", async () => {
    const { lead, labs, website } = await setup();
    expect((await patch(lead, website, { parentId: labs })).status).toBe(404);
    expect(await stored(website)).toMatchObject({ name: "Website" });
  });

  it("a lead with no branch of their own, a member and a guest can't change any project", async () => {
    const { team, labs, coding } = await setup();
    const otherLead = await team.addMember("Other lead", "lead");
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, labs);
    for (const who of [otherLead, team.internId, guest]) {
      expect((await create(who, { name: "X", parentId: labs })).status, who).toBe(404);
      expect((await patch(who, coding, { name: "X" })).status, who).toBe(404);
      expect((await archive(who, coding)).status, who).toBe(404);
    }
  });
});

describe("step 1.09: loops, owners and the audit log", () => {
  it("refuses a move under a grandchild, and moving a project under itself", async () => {
    const { team, root, coding } = await makeTree();
    const deep = await team.addProject("Deep", coding);
    for (const parentId of [deep, coding, root]) {
      const res = await as(team.adminId, `/api/projects/${root}`, {
        method: "PATCH",
        body: { parentId },
      });
      expect(res.status, parentId).toBe(400);
    }
  });

  it("puts only an invited or active member of the same team in charge", async () => {
    const { team, labs } = await makeTree();
    const other = await makeTeam();
    const revoked = await team.addMember("Gone", "lead");
    await db().update(members).set({ status: "revoked" }).where(eq(members.id, revoked));
    const res = (ownerMemberId: string) =>
      as(team.adminId, `/api/projects/${labs}`, { method: "PATCH", body: { ownerMemberId } });
    expect((await res(other.memberId)).status).toBe(400);
    expect((await res(revoked)).status).toBe(400);
  });

  it("lists who can be put in charge for anyone who manages a project, and 404 for everyone else", async () => {
    const { team, labs } = await makeTree();
    const lead = await team.addMember("Lead", "lead");
    await team.own(lead, labs);
    for (const who of [team.adminId, lead]) {
      const res = await as(who, "/api/projects/owners");
      expect(res.status).toBe(200);
      const { people } = (await res.json()) as { people: { id: string; role: string }[] };
      expect(people.map((p) => p.id)).toContain(lead);
      expect(people.map((p) => p.id)).toContain(team.adminId);
    }
    expect((await as(team.memberId, "/api/projects/owners")).status).toBe(404);
    expect((await as(team.internId, "/api/projects/owners")).status).toBe(404);
  });

  it("writes an audit row for every change", async () => {
    const { team, labs } = await makeTree();
    const res = await as(team.adminId, "/api/projects", { body: { name: "New", parentId: labs } });
    const { id } = (await res.json()) as { id: string };
    await as(team.adminId, `/api/projects/${id}`, { method: "PATCH", body: { name: "Renamed" } });
    await as(team.adminId, `/api/projects/${id}/archive`, { body: {} });
    const rows = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.targetId, id)));
    expect(rows.map((r) => r.action).sort()).toEqual([
      "project.archived",
      "project.created",
      "project.updated",
    ]);
    expect(rows.every((r) => r.actorId === team.adminId && r.targetKind === "project")).toBe(true);
    expect(rows.find((r) => r.action === "project.updated")?.detail).toEqual({ fields: ["name"] });
  });
});
