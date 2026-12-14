import type { DecisionResponse, DecisionsResponse, SearchResponse } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { auditLog, decisions, tasks } from "../src/db/schema";
import { as, db, errorBody, makeTeam } from "./helpers";

// Step 3.04: the decision log.

type Team = Awaited<ReturnType<typeof makeTeam>>;

beforeEach(async () => {
  await db().run("DELETE FROM teams");
});

const DAY = 24 * 60 * 60 * 1000;

const body = (team: Team, overrides: Record<string, unknown> = {}) => ({
  title: "Store files in R2",
  decisionMd: "Every upload goes to **R2**.",
  whyMd: "It has no egress fees.",
  decidedBy: team.adminId,
  decidedOn: "2026-12-14",
  projectId: team.projectA,
  ...overrides,
});

async function record(memberId: string, payload: Record<string, unknown>) {
  const res = await as(memberId, "/api/decisions", { body: payload });
  return {
    res,
    decision: res.status === 201 ? ((await res.json()) as DecisionResponse).decision : null,
  };
}

async function recorded(memberId: string, payload: Record<string, unknown>) {
  const { res, decision } = await record(memberId, payload);
  expect(res.status).toBe(201);
  return decision!;
}

async function list(memberId: string, query = "") {
  const res = await as(memberId, `/api/decisions${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as DecisionsResponse;
}

async function search(memberId: string, q: string) {
  const res = await as(memberId, `/api/search?q=${encodeURIComponent(q)}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as SearchResponse).decisions;
}

let seq = 0;
async function addTask(team: Team, projectId: string) {
  seq += 1;
  const id = ulid();
  const now = Date.now();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      number: seq,
      projectId,
      title: `Task ${seq}`,
      createdBy: team.adminId,
      createdAt: now,
      updatedAt: now,
    });
  return id;
}

/** Moves a decision's recording time back, as if it had been recorded that long ago. */
const age = (id: string, ms: number) =>
  db()
    .update(decisions)
    .set({ createdAt: Date.now() - ms })
    .where(eq(decisions.id, id));

describe("recording a decision", () => {
  it("records one with who decided and when, and audits it", async () => {
    const team = await makeTeam();
    const decision = await recorded(team.adminId, body(team));
    expect(decision).toMatchObject({
      title: "Store files in R2",
      decisionMd: "Every upload goes to **R2**.",
      whyMd: "It has no egress fees.",
      decidedBy: { id: team.adminId, name: "Admin" },
      decidedOn: "2026-12-14",
      project: { id: team.projectA, name: "Project A" },
      task: null,
      supersedes: null,
      supersededBy: null,
      superseded: false,
      createdByName: "Admin",
      canEdit: true,
      canSupersede: true,
    });
    expect(decision.editableUntil).toBe(decision.createdAt + DAY);
    const audits = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.targetId, decision.id));
    expect(audits).toEqual([{ action: "decision.recorded" }]);
  });

  it("owners record for the whole team; leads only in their own branches; members never", async () => {
    const team = await makeTeam();
    await team.own(team.memberId, team.projectA);
    expect((await record(team.adminId, body(team, { projectId: null }))).res.status).toBe(201);
    expect((await record(team.memberId, body(team))).res.status).toBe(201);

    const elsewhere = await record(team.memberId, body(team, { projectId: team.projectB }));
    expect(elsewhere.res.status).toBe(404);
    const teamWide = await record(team.memberId, body(team, { projectId: null }));
    expect(teamWide.res.status).toBe(403);
    const intern = await record(team.internId, body(team));
    expect(intern.res.status).toBe(403);

    expect((await list(team.memberId)).canRecord).toBe(true);
    expect((await list(team.internId)).canRecord).toBe(false);
    expect((await list(team.internId, `?projectId=${team.projectA}`)).canRecord).toBe(false);
  });

  it("whoever decided is a person in this team who isn't a guest", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const guestId = await team.addMember("Guest", "guest");
    const leftId = await team.addMember("Left", "lead", "ended");
    for (const decidedBy of [other.adminId, guestId]) {
      const { res } = await record(team.adminId, body(team, { decidedBy }));
      expect(res.status).toBe(400);
    }
    // Someone who has since left still decided what they decided.
    expect((await record(team.adminId, body(team, { decidedBy: leftId }))).res.status).toBe(201);
  });

  it("refuses a project of another team, or an archived one", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    expect((await record(team.adminId, body(team, { projectId: other.projectA }))).res.status).toBe(
      404,
    );
    const archived = await team.addProject("Old");
    await db().run(`UPDATE projects SET archived_at = 1 WHERE id = '${archived}'`);
    // Archived projects leave everyone's access list, so it's the same 404.
    expect((await record(team.adminId, body(team, { projectId: archived }))).res.status).toBe(404);
  });

  it("validates the body", async () => {
    const team = await makeTeam();
    const bad = [
      body(team, { title: "" }),
      body(team, { decisionMd: " " }),
      body(team, { decidedOn: "14/12/2026" }),
      body(team, { extra: true }),
    ];
    for (const payload of bad) {
      const { res } = await record(team.adminId, payload);
      expect(res.status).toBe(400);
    }
  });
});

describe("the 24-hour rule", () => {
  it("can be corrected in the first 24 hours, and never after", async () => {
    const team = await makeTeam();
    const decision = await recorded(team.adminId, body(team));
    const edit = {
      title: "Store uploads in R2",
      decisionMd: "Every upload goes to R2.",
      whyMd: "",
      decidedBy: team.memberId,
      decidedOn: "2026-12-13",
    };
    await age(decision.id, DAY - 60_000);
    const res = await as(team.adminId, `/api/decisions/${decision.id}`, {
      method: "PUT",
      body: edit,
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as DecisionResponse).decision).toMatchObject({
      title: "Store uploads in R2",
      decidedBy: { id: team.memberId, name: "Member" },
      decidedOn: "2026-12-13",
      canEdit: true,
    });

    await age(decision.id, DAY);
    const late = await as(team.adminId, `/api/decisions/${decision.id}`, {
      method: "PUT",
      body: { ...edit, title: "Too late" },
    });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual(errorBody("decision_locked"));
    const after = await as(team.adminId, `/api/decisions/${decision.id}`);
    expect(((await after.json()) as DecisionResponse).decision).toMatchObject({
      title: "Store uploads in R2",
      canEdit: false,
      canSupersede: true,
    });
  });

  it("only people who may record there can correct it, and it can't be moved", async () => {
    const team = await makeTeam();
    const decision = await recorded(team.adminId, body(team));
    const edit = {
      title: "Changed",
      decisionMd: "Changed",
      decidedBy: team.adminId,
      decidedOn: "2026-12-14",
    };
    const intern = await as(team.internId, `/api/decisions/${decision.id}`, {
      method: "PUT",
      body: edit,
    });
    expect(intern.status).toBe(403);
    const moved = await as(team.adminId, `/api/decisions/${decision.id}`, {
      method: "PUT",
      body: { ...edit, projectId: team.projectB },
    });
    expect(moved.status).toBe(400);
  });
});

describe("superseding", () => {
  it("a newer decision replaces an older one, and both stay visible, linked", async () => {
    const team = await makeTeam();
    const older = await recorded(team.adminId, body(team));
    await age(older.id, 3 * DAY);
    const newer = await recorded(
      team.adminId,
      body(team, {
        title: "Store files in R2, images through Images",
        decidedOn: "2026-12-20",
        supersedesId: older.id,
      }),
    );
    expect(newer.supersedes).toEqual({ id: older.id, title: older.title });

    const { decisions: shown } = await list(team.internId, `?projectId=${team.projectA}`);
    expect(shown.map((d) => d.id)).toEqual([newer.id, older.id]);
    expect(shown[1]).toMatchObject({
      superseded: true,
      supersededBy: { id: newer.id, title: newer.title },
      canSupersede: false,
    });
    const audits = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.targetId, newer.id));
    expect(audits).toEqual([{ action: "decision.superseded" }]);
  });

  it("each decision is replaced at most once", async () => {
    const team = await makeTeam();
    const older = await recorded(team.adminId, body(team));
    await recorded(team.adminId, body(team, { supersedesId: older.id }));
    const again = await record(team.adminId, body(team, { supersedesId: older.id }));
    expect(again.res.status).toBe(409);
    expect(await again.res.json()).toEqual(errorBody("decision_superseded"));
  });

  it("the newer one sits in the same place as the old one", async () => {
    const team = await makeTeam();
    const older = await recorded(team.adminId, body(team));
    const moved = await record(
      team.adminId,
      body(team, { projectId: team.projectB, supersedesId: older.id }),
    );
    expect(moved.res.status).toBe(400);
    const teamWide = await record(
      team.adminId,
      body(team, { projectId: null, supersedesId: older.id }),
    );
    expect(teamWide.res.status).toBe(400);
  });

  it("can't replace a decision the person can't see, or another team's", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    await team.own(team.memberId, team.projectA);
    const hidden = await recorded(team.adminId, body(team, { projectId: team.projectB }));
    const theirs = await recorded(other.adminId, body(other));
    for (const supersedesId of [hidden.id, theirs.id]) {
      const { res } = await record(team.memberId, body(team, { supersedesId }));
      expect(res.status).toBe(404);
    }
  });
});

describe("visibility", () => {
  it("follows project access; team-wide decisions are everyone's but a guest's", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const guestId = await team.addMember("Guest", "guest");
    await team.grant(guestId, team.projectA);
    const inA = await recorded(team.adminId, body(team, { title: "In A" }));
    const inB = await recorded(
      team.adminId,
      body(team, { title: "In B", projectId: team.projectB }),
    );
    const teamWide = await recorded(team.adminId, body(team, { title: "Team", projectId: null }));
    await recorded(other.adminId, body(other, { title: "Theirs" }));

    const titles = async (memberId: string) =>
      (await list(memberId)).decisions.map((d) => d.title).sort();
    expect(await titles(team.adminId)).toEqual(["In A", "In B", "Team"]);
    expect(await titles(team.internId)).toEqual(["In A", "Team"]);

    expect((await as(team.internId, `/api/decisions/${inB.id}`)).status).toBe(404);
    expect((await as(team.internId, `/api/decisions/${teamWide.id}`)).status).toBe(200);
    expect((await as(other.adminId, `/api/decisions/${inA.id}`)).status).toBe(404);
    expect((await as(team.internId, `/api/decisions?projectId=${team.projectB}`)).status).toBe(404);
    expect((await as(guestId, "/api/decisions")).status).toBe(404);
    expect((await as(guestId, `/api/decisions/${inA.id}`)).status).toBe(404);
  });

  it("doesn't name a newer decision the reader can't see", async () => {
    const team = await makeTeam();
    const older = await recorded(team.adminId, body(team, { projectId: null }));
    // Written straight to the table: the API keeps a newer decision in the same place, but older rows or a moved task can differ.
    await db().insert(decisions).values({
      id: ulid(),
      teamId: team.teamId,
      projectId: team.projectB,
      title: "Hidden newer",
      decisionMd: "x",
      decidedBy: team.adminId,
      decidedOn: "2026-12-15",
      supersedesId: older.id,
      createdBy: team.adminId,
      createdAt: Date.now(),
    });
    const res = await as(team.internId, `/api/decisions/${older.id}`);
    expect(((await res.json()) as DecisionResponse).decision).toMatchObject({
      superseded: true,
      supersededBy: null,
    });
  });
});

describe("decisions on a task", () => {
  it("belong to the task's project, show on the task, and follow it when it moves", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team, team.projectA);
    const wrongProject = await record(
      team.adminId,
      body(team, { taskId, projectId: team.projectB }),
    );
    expect(wrongProject.res.status).toBe(400);
    const decision = await recorded(team.adminId, body(team, { taskId, title: "Use kestrel" }));
    expect(decision.task).toMatchObject({ id: taskId, title: expect.any(String) });
    expect((await list(team.internId, `?taskId=${taskId}`)).decisions).toHaveLength(1);
    expect(await search(team.internId, "kestrel")).toHaveLength(1);

    const moved = await as(team.adminId, `/api/tasks/${taskId}`, {
      method: "PATCH",
      body: { projectId: team.projectB },
    });
    expect(moved.status).toBe(200);
    const [row] = await db()
      .select({ projectId: decisions.projectId })
      .from(decisions)
      .where(and(eq(decisions.id, decision.id), eq(decisions.teamId, team.teamId)));
    expect(row?.projectId).toBe(team.projectB);
    expect((await as(team.internId, `/api/decisions/${decision.id}`)).status).toBe(404);
    expect(await search(team.internId, "kestrel")).toEqual([]);
    expect(await search(team.adminId, "kestrel")).toHaveLength(1);
  });

  it("stay when the task is archived, without linking to it", async () => {
    const team = await makeTeam();
    const taskId = await addTask(team, team.projectA);
    const decision = await recorded(team.adminId, body(team, { taskId, title: "Use plover" }));
    expect((await as(team.adminId, `/api/tasks/${taskId}/archive`, { body: {} })).status).toBe(200);
    const res = await as(team.adminId, `/api/decisions/${decision.id}`);
    expect(((await res.json()) as DecisionResponse).decision.task).toBeNull();
    expect(await search(team.adminId, "plover")).toHaveLength(1);
  });

  it("a task the person can't see is the same 404 as none", async () => {
    const team = await makeTeam();
    await team.own(team.memberId, team.projectA);
    const taskId = await addTask(team, team.projectB);
    const { res } = await record(team.memberId, body(team, { taskId, projectId: team.projectB }));
    expect(res.status).toBe(404);
  });
});

describe("search", () => {
  it("finds a decision by its title, the decision or why, by project access", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    await recorded(team.adminId, body(team, { title: "Pick osprey", whyMd: "Cheaper than heron" }));
    await recorded(
      team.adminId,
      body(team, { title: "Pick falcon", decisionMd: "Use heron", projectId: team.projectB }),
    );
    await recorded(team.adminId, body(team, { title: "Team egret", projectId: null }));

    expect((await search(team.adminId, "heron")).map((d) => d.title).sort()).toEqual([
      "Pick falcon",
      "Pick osprey",
    ]);
    expect(await search(team.internId, "heron")).toMatchObject([
      {
        title: "Pick osprey",
        projectName: "Project A",
        decidedOn: "2026-12-14",
        superseded: false,
      },
    ]);
    expect(await search(team.internId, "egret")).toMatchObject([{ projectName: null }]);
    expect(await search(other.adminId, "heron")).toEqual([]);
  });

  it("a correction replaces the old words, and a replaced decision says so", async () => {
    const team = await makeTeam();
    const decision = await recorded(team.adminId, body(team, { title: "Pick grebe" }));
    await as(team.adminId, `/api/decisions/${decision.id}`, {
      method: "PUT",
      body: {
        title: "Pick tern",
        decisionMd: "x",
        decidedBy: team.adminId,
        decidedOn: "2026-12-14",
      },
    });
    expect(await search(team.adminId, "grebe")).toEqual([]);
    expect(await search(team.adminId, "tern")).toHaveLength(1);

    await recorded(team.adminId, body(team, { title: "Pick skua", supersedesId: decision.id }));
    expect(await search(team.adminId, "tern")).toMatchObject([{ superseded: true }]);
  });
});
