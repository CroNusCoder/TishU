import {
  addIstDays,
  DEFAULT_TEAM_SETTINGS,
  endOfIstDay,
  istDay,
  startOfIstDay,
  DONE_PAGE_SIZE,
  type ListTasksResponse,
  RECENT_DONE_DAYS,
  type TaskDetail,
} from "@tishu/shared";
import { and, asc, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auditLog, mentions, tasks, teams } from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;
const DAY = 86_400_000;
type Summary = { id: string; title: string; status: string; checklistDone: number };

afterEach(() => {
  vi.useRealTimers();
});

async function create(who: string, body: Record<string, unknown>) {
  const res = await as(who, "/api/tasks", { body });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const detail = async (who: string, id: string) => {
  const res = await as(who, `/api/tasks/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as TaskDetail;
};

const list = async (who: string, query = "") => {
  const res = await as(who, `/api/tasks${query}`);
  expect(res.status).toBe(200);
  return ((await res.json()) as { tasks: Summary[] }).tasks;
};

const home = async (who: string) => {
  const res = await as(who, "/api/home");
  expect(res.status).toBe(200);
  return (await res.json()) as Record<"toReview" | "overdue" | "today" | "week", Summary[]>;
};

const changedAt = async (team: Team) => {
  const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
  return row?.changedAt ?? 0;
};

describe("creating a task", () => {
  it("saves every field and returns them in the detail", async () => {
    const team = await makeTeam();
    const dueAt = Date.now() + 86_400_000;
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "  Draft MCQs ",
      details: "Topics: loops",
      assigneeId: team.internId,
      priority: "high",
      dueAt,
      checklist: ["One", "Two"],
    });
    const task = await detail(team.adminId, id);
    expect(task).toMatchObject({
      title: "Draft MCQs",
      details: "Topics: loops",
      assigneeId: team.internId,
      assigneeName: "Intern",
      createdByName: "Admin",
      priority: "high",
      status: "todo",
      dueAt,
      projectName: "Project A",
      checklistDone: 0,
      checklistTotal: 2,
    });
    expect(task.checklist.map((item) => item.label)).toEqual(["One", "Two"]);
  });

  it.each([
    ["no title", { title: "  " }],
    ["a bad priority", { title: "T", priority: "urgent" }],
    ["a deadline that isn't a time", { title: "T", dueAt: "tomorrow" }],
    ["a checklist that's too long", { title: "T", checklist: Array(101).fill("x") }],
  ])("rejects %s", async (_name, fields) => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, ...fields },
    });
    expect(res.status).toBe(400);
  });

  it("rejects a prompt version from another team", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const made = await as(other.adminId, "/api/prompts", { body: { title: "P", body: "B" } });
    const { id } = (await made.json()) as { id: string };
    const rows = await db().all<{ id: string }>(
      `SELECT id FROM prompt_versions WHERE prompt_id = '${id}'`,
    );
    const res = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "T", promptVersionId: rows[0]?.id },
    });
    expect(res.status).toBe(400);
  });
});

describe("listing tasks", () => {
  it("filters by mine, status, project and due before", async () => {
    const team = await makeTeam();
    const child = await team.addProject("Child", team.projectA);
    const soon = Date.now() + 1000;
    const a = await create(team.adminId, {
      projectId: team.projectA,
      title: "A",
      assigneeId: team.internId,
      dueAt: soon,
    });
    const b = await create(team.adminId, {
      projectId: child,
      title: "B",
      assigneeId: team.adminId,
    });
    const c = await create(team.adminId, { projectId: team.projectB, title: "C" });
    await as(team.adminId, `/api/tasks/${b}`, { method: "PATCH", body: { status: "doing" } });

    const ids = async (query: string) => (await list(team.adminId, query)).map((t) => t.id).sort();
    expect(await ids("")).toEqual([a, b, c].sort());
    expect(await ids("?scope=mine")).toEqual([b]);
    expect(await ids("?status=doing")).toEqual([b]);
    expect(await ids(`?dueBefore=${soon + 1}`)).toEqual([a]);
    expect(await ids(`?dueBefore=${soon}`)).toEqual([]);
    // A project includes what's under it.
    expect(await ids(`?projectId=${team.projectA}`)).toEqual([a, b].sort());
    expect(await ids(`?projectId=${child}`)).toEqual([b]);
  });

  it("rejects bad filters", async () => {
    const team = await makeTeam();
    for (const query of ["?status=nope", "?scope=nope", "?dueBefore=soon", "?extra=1"]) {
      expect((await as(team.adminId, `/api/tasks${query}`)).status, query).toBe(400);
    }
  });

  it("puts open tasks first, soonest first with no deadline last, then the latest done", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const make = (title: string, dueAt: number | null) =>
      create(team.adminId, { projectId: team.projectA, title, dueAt });
    const noDate = await make("No date", null);
    const later = await make("Later", now + 5000);
    const sooner = await make("Sooner", now + 1000);
    const done = await make("Done", now);
    await as(team.adminId, `/api/tasks/${done}`, { method: "PATCH", body: { status: "done" } });
    expect((await list(team.adminId)).map((t) => t.id)).toEqual([sooner, later, noDate, done]);
  });

  it("shows nothing from other teams or from projects someone can't see", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    await create(other.adminId, { projectId: other.projectA, title: "Other team" });
    const hidden = await create(team.adminId, { projectId: team.projectB, title: "Hidden" });
    const seen = await create(team.adminId, { projectId: team.projectA, title: "Seen" });

    expect((await list(team.internId)).map((t) => t.id)).toEqual([seen]);
    expect((await list(team.adminId)).map((t) => t.id)).toEqual(expect.arrayContaining([hidden]));
    expect((await list(team.adminId)).map((t) => t.title)).not.toContain("Other team");
    expect((await as(team.internId, `/api/tasks?projectId=${team.projectB}`)).status).toBe(404);
    expect((await as(team.adminId, `/api/tasks?projectId=${other.projectA}`)).status).toBe(404);
  });

  it("shows done tasks from the last 14 days, then pages older ones without skipping any finished together", async () => {
    const team = await makeTeam();
    const now = Date.now();
    const open = await create(team.adminId, { projectId: team.projectA, title: "Open" });
    const recent = await create(team.adminId, { projectId: team.projectA, title: "Recent" });
    const older: string[] = [];
    for (let i = 0; i < DONE_PAGE_SIZE + 10; i += 1) {
      older.push(await create(team.adminId, { projectId: team.projectA, title: `Older ${i}` }));
    }
    await db()
      .update(tasks)
      .set({ status: "done", doneAt: now - DAY })
      .where(eq(tasks.id, recent));
    // Twenty closed in one go at the same moment, the rest a day apart, all over 14 days ago.
    for (const [i, id] of older.entries()) {
      const doneAt = i < 20 ? now - 30 * DAY : now - (40 + i) * DAY;
      await db().update(tasks).set({ status: "done", doneAt }).where(eq(tasks.id, id));
    }

    const read = async (query: string) => {
      const res = await as(team.adminId, `/api/tasks${query}`);
      expect(res.status, query).toBe(200);
      return (await res.json()) as ListTasksResponse;
    };
    const first = await read("");
    expect(first.tasks.map((t) => t.id)).toEqual([open, recent]);
    expect(first.olderDoneBefore).toBeGreaterThanOrEqual(now - RECENT_DONE_DAYS * DAY);
    expect(first.olderDoneBefore).toBeLessThanOrEqual(Date.now() - RECENT_DONE_DAYS * DAY);
    expect(first.olderDoneBeforeId).toBeNull();

    const seen: string[] = [];
    let cursor: string | null = `?doneBefore=${first.olderDoneBefore}`;
    let pages = 0;
    while (cursor !== null) {
      const page: ListTasksResponse = await read(cursor);
      expect(page.tasks.length).toBeLessThanOrEqual(DONE_PAGE_SIZE);
      seen.push(...page.tasks.map((t) => t.id));
      pages += 1;
      cursor =
        page.olderDoneBefore === null
          ? null
          : `?doneBefore=${page.olderDoneBefore}&doneBeforeId=${page.olderDoneBeforeId}`;
    }
    expect(pages).toBe(2);
    expect(seen.sort()).toEqual([...older].sort());
    // Only done tasks come in a page, and asking for another status there finds nothing.
    expect((await read(`?doneBefore=${now}&status=doing`)).tasks).toEqual([]);
  });

  it("leaves out archived tasks", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, { projectId: team.projectA, title: "Old" });
    expect((await as(team.adminId, `/api/tasks/${id}/archive`, { body: {} })).status).toBe(200);
    expect(await list(team.adminId)).toEqual([]);
    expect((await as(team.adminId, `/api/tasks/${id}`)).status).toBe(404);
  });
});

describe("who can change a task", () => {
  const patch = (who: string, id: string, body: unknown) =>
    as(who, `/api/tasks/${id}`, { method: "PATCH", body });

  it("the assignee can change the status but not what the task is", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      assigneeId: team.internId,
    });
    expect((await patch(team.internId, id, { status: "doing" })).status).toBe(200);
    for (const body of [
      { title: "New" },
      { dueAt: Date.now() + 99_999 },
      { priority: "low" },
      { details: "x" },
      { assigneeId: team.adminId },
      { status: "done", title: "New" },
    ]) {
      expect((await patch(team.internId, id, body)).status, JSON.stringify(body)).toBe(403);
    }
    expect((await as(team.internId, `/api/tasks/${id}/archive`, { body: {} })).status).toBe(403);
    expect((await detail(team.internId, id)).status).toBe("doing");
  });

  it("a lead can do both in their own branch, even when someone else has the task", async () => {
    const team = await makeTeam();
    await team.own(team.memberId, team.projectA);
    const id = await create(team.memberId, {
      projectId: team.projectA,
      title: "T",
      assigneeId: team.internId,
    });
    expect((await patch(team.memberId, id, { status: "done", title: "New" })).status).toBe(200);
    const task = await detail(team.memberId, id);
    expect(task).toMatchObject({ title: "New", status: "done" });
    expect(task.can).toEqual({ edit: true, work: true, assign: true, comment: true });
    expect((await detail(team.internId, id)).can).toEqual({
      edit: false,
      work: true,
      assign: false,
      comment: true,
    });
  });

  it("someone uninvolved can read and comment, and nothing else", async () => {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectA);
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      assigneeId: team.internId,
      checklist: ["One"],
    });
    const task = await detail(team.memberId, id);
    expect(task.can).toEqual({ edit: false, work: false, assign: false, comment: true });
    const item = task.checklist[0]?.id;
    const url = `/api/tasks/${id}/checklist`;
    expect((await patch(team.memberId, id, { status: "doing" })).status).toBe(403);
    expect((await as(team.memberId, url, { body: { label: "Mine" } })).status).toBe(403);
    expect(
      (await as(team.memberId, `${url}/${item}`, { method: "PATCH", body: { done: true } })).status,
    ).toBe(403);
    expect((await as(team.memberId, `${url}/${item}`, { method: "DELETE", body: {} })).status).toBe(
      403,
    );
    expect(
      (await as(team.memberId, `/api/tasks/${id}/comments`, { body: { body: "Hi" } })).status,
    ).toBe(201);
  });

  it("a member who creates their own task can't hand it to someone unless the setting is on", async () => {
    const team = await makeTeam();
    const id = await create(team.internId, { projectId: team.projectA, title: "Mine" });
    expect((await patch(team.internId, id, { assigneeId: team.adminId })).status).toBe(403);
    await db().update(teams).set({ membersCanAssign: true }).where(eq(teams.id, team.teamId));
    expect((await patch(team.internId, id, { assigneeId: team.adminId })).status).toBe(200);
  });

  it("nobody can assign or move a task so the assignee can't see it", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      assigneeId: team.internId,
    });
    expect((await patch(team.adminId, id, { projectId: team.projectB })).status).toBe(400);
    expect((await detail(team.adminId, id)).projectId).toBe(team.projectA);
    // Clearing the assignee at the same time makes the move fine.
    expect(
      (await patch(team.adminId, id, { projectId: team.projectB, assigneeId: null })).status,
    ).toBe(200);
  });

  it("access to a parent project is enough to be assigned something under it", async () => {
    const team = await makeTeam();
    const child = await team.addProject("Child", team.projectA);
    const id = await create(team.adminId, {
      projectId: child,
      title: "T",
      assigneeId: team.internId,
    });
    expect((await detail(team.internId, id)).assigneeId).toBe(team.internId);
  });

  it("sets and clears the done time only when the status really changes", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, { projectId: team.projectA, title: "T" });
    await patch(team.adminId, id, { status: "done" });
    const first = (await detail(team.adminId, id)).doneAt;
    expect(first).not.toBeNull();
    await db().update(tasks).set({ doneAt: 123 }).where(eq(tasks.id, id));
    await patch(team.adminId, id, { status: "done" });
    expect((await detail(team.adminId, id)).doneAt).toBe(123);
    await patch(team.adminId, id, { status: "todo" });
    expect((await detail(team.adminId, id)).doneAt).toBeNull();
  });

  it("can't touch another team's task or checklist item", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const id = await create(other.adminId, {
      projectId: other.projectA,
      title: "T",
      checklist: ["One"],
    });
    const item = (await detail(other.adminId, id)).checklist[0]?.id;
    const paths: [string, string, unknown][] = [
      ["GET", `/api/tasks/${id}`, undefined],
      ["PATCH", `/api/tasks/${id}`, { status: "done" }],
      ["POST", `/api/tasks/${id}/archive`, {}],
      ["POST", `/api/tasks/${id}/checklist`, { label: "x" }],
      ["PATCH", `/api/tasks/${id}/checklist/${item}`, { done: true }],
      ["DELETE", `/api/tasks/${id}/checklist/${item}`, {}],
      ["POST", `/api/tasks/${id}/comments`, { body: "x" }],
    ];
    for (const [method, path, body] of paths) {
      const res = await as(team.adminId, path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it("a checklist item from another task on the same team is a 404", async () => {
    const team = await makeTeam();
    const first = await create(team.adminId, {
      projectId: team.projectA,
      title: "A",
      checklist: ["One"],
    });
    const second = await create(team.adminId, { projectId: team.projectA, title: "B" });
    const item = (await detail(team.adminId, first)).checklist[0]?.id;
    const res = await as(team.adminId, `/api/tasks/${second}/checklist/${item}`, {
      method: "PATCH",
      body: { done: true },
    });
    expect(res.status).toBe(404);
  });
});

describe("the checklist", () => {
  it("adds in order, ticks, renames, deletes and counts; the assignee only ticks", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      assigneeId: team.internId,
      checklist: ["One"],
    });
    const url = `/api/tasks/${id}/checklist`;
    expect((await as(team.internId, url, { body: { label: "Mine" } })).status).toBe(403);
    const added = await as(team.adminId, url, { body: { label: "Two" } });
    expect(added.status).toBe(201);
    const twoId = ((await added.json()) as { id: string }).id;

    let task = await detail(team.internId, id);
    expect(task.checklist.map((item) => item.label)).toEqual(["One", "Two"]);

    const tick = await as(team.internId, `${url}/${twoId}`, {
      method: "PATCH",
      body: { done: true },
    });
    expect(tick.status).toBe(200);
    const rename = { method: "PATCH", body: { label: "Second" } };
    expect((await as(team.internId, `${url}/${twoId}`, rename)).status).toBe(403);
    expect((await as(team.adminId, `${url}/${twoId}`, rename)).status).toBe(200);
    task = await detail(team.internId, id);
    expect(task).toMatchObject({ checklistDone: 1, checklistTotal: 2 });
    expect(task.checklist[1]).toMatchObject({ label: "Second", done: true });

    expect(
      (await as(team.internId, `${url}/${twoId}`, { method: "DELETE", body: {} })).status,
    ).toBe(403);
    await as(team.adminId, `${url}/${twoId}`, { method: "DELETE", body: {} });
    expect((await detail(team.internId, id)).checklistTotal).toBe(1);
  });

  it("rejects an empty change and an empty label", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      checklist: ["One"],
    });
    const item = (await detail(team.adminId, id)).checklist[0]?.id;
    const url = `/api/tasks/${id}/checklist`;
    expect((await as(team.adminId, url, { body: { label: " " } })).status).toBe(400);
    expect((await as(team.adminId, `${url}/${item}`, { method: "PATCH", body: {} })).status).toBe(
      400,
    );
  });
});

describe("comments and @mentions", () => {
  const comment = async (who: string, id: string, body: string) => {
    const res = await as(who, `/api/tasks/${id}/comments`, { body: { body } });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; mentions: string[] };
  };

  it("saves mentions of team members in the mentions table", async () => {
    const team = await makeTeam();
    const sai = await team.addMember("Sai Kiran", "admin");
    const id = await create(team.adminId, { projectId: team.projectA, title: "T" });

    const made = await comment(team.adminId, id, "@Sai Kiran and @intern please check");
    expect(made.mentions.sort()).toEqual([sai, team.internId].sort());

    const rows = await db().select().from(mentions).where(eq(mentions.commentId, made.id));
    expect(rows.map((r) => r.memberId).sort()).toEqual([sai, team.internId].sort());

    const task = await detail(team.adminId, id);
    expect(task.comments[0]).toMatchObject({
      authorName: "Admin",
      body: "@Sai Kiran and @intern please check",
    });
    expect(task.comments[0]?.mentions.map((m) => m.name).sort()).toEqual(["Intern", "Sai Kiran"]);
  });

  it("only matches people who can see the task", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    await other.addMember("Outsider", "admin");
    await team.addMember("Revoked", "admin", "revoked");
    const id = await create(team.adminId, { projectId: team.projectB, title: "T" });
    // The intern is on project A only, and project B's task would be a dead link for them.
    const made = await comment(team.adminId, id, "@Intern @Outsider @Revoked hello");
    expect(made.mentions).toEqual([]);
  });

  it("stores comments as written, so markup stays plain text", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, { projectId: team.projectA, title: "T" });
    await comment(team.adminId, id, "<img src=x onerror=alert(1)>");
    expect((await detail(team.adminId, id)).comments[0]?.body).toBe("<img src=x onerror=alert(1)>");
  });

  it("the people list and project people follow project access", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, { projectId: team.projectA, title: "T" });
    const names = (await detail(team.adminId, id)).people.map((p) => p.name);
    expect(names).toEqual(["Admin", "Intern"]);

    const res = await as(team.internId, `/api/projects/${team.projectA}/people`);
    expect(((await res.json()) as { people: unknown[] }).people).toHaveLength(2);
    expect((await as(team.internId, `/api/projects/${team.projectB}/people`)).status).toBe(404);
  });
});

describe("the project path", () => {
  it("runs from the top down and hides what the member can't see", async () => {
    const team = await makeTeam();
    const middle = await team.addProject("Middle", team.projectB);
    const leaf = await team.addProject("Leaf", middle);
    await team.grant(team.internId, middle);
    const id = await create(team.adminId, { projectId: leaf, title: "T" });
    expect((await detail(team.adminId, id)).projectPath).toEqual(["Project B", "Middle", "Leaf"]);
    expect((await detail(team.internId, id)).projectPath).toEqual(["Middle", "Leaf"]);
  });
});

describe("GET /api/home", () => {
  // 15:00 IST on 10 June 2026, as UTC.
  const AFTERNOON = Date.UTC(2026, 5, 10, 9, 30);
  const today = istDay(AFTERNOON);

  const atIst = (day: string, hours: number, minutes: number) =>
    startOfIstDay(day) + (hours * 60 + minutes) * 60_000;

  const titles = async (who: string) => {
    const body = await home(who);
    return {
      overdue: body.overdue.map((t) => t.title),
      today: body.today.map((t) => t.title),
      week: body.week.map((t) => t.title),
    };
  };

  async function setUp() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(AFTERNOON);
    const team = await makeTeam();
    const add = (title: string, dueAt: number | null, assigneeId = team.internId) =>
      create(team.adminId, { projectId: team.projectA, title, dueAt, assigneeId });
    return { team, add };
  }

  it("a task due 23:30 IST belongs to that day, though that's 18:00 UTC", async () => {
    const { team, add } = await setUp();
    await add("Late tonight", atIst(today, 23, 30));
    expect(await titles(team.internId)).toEqual({
      overdue: [],
      today: ["Late tonight"],
      week: [],
    });
  });

  it("a task due just after midnight IST is tomorrow, though it's still today in UTC", async () => {
    const { team, add } = await setUp();
    const dueAt = atIst(addIstDays(today, 1), 0, 10);
    expect(new Date(dueAt).getUTCDate()).toBe(new Date(AFTERNOON).getUTCDate());
    await add("Just after midnight", dueAt);
    expect(await titles(team.internId)).toEqual({
      overdue: [],
      today: [],
      week: ["Just after midnight"],
    });
  });

  it("splits overdue, today, the next 7 days, and leaves out anything later", async () => {
    const { team, add } = await setUp();
    await add("Overdue from yesterday", atIst(addIstDays(today, -1), 18, 0));
    await add("Earlier today, so overdue", atIst(today, 9, 0));
    await add("Tonight", atIst(today, 21, 0));
    await add("Last day of the week", endOfIstDay(addIstDays(today, 7)));
    await add("Beyond the week", endOfIstDay(addIstDays(today, 7)) + 1);
    await add("No deadline", null);
    expect(await titles(team.internId)).toEqual({
      overdue: ["Overdue from yesterday", "Earlier today, so overdue"],
      today: ["Tonight"],
      week: ["Last day of the week"],
    });
  });

  it("holds only your own open tasks", async () => {
    const { team, add } = await setUp();
    const due = atIst(today, 21, 0);
    await add("Someone else's", due, team.adminId);
    const finished = await add("Finished", due);
    // The admin made it, so they review it: they mark it done (step 1.13).
    await as(team.adminId, `/api/tasks/${finished}`, {
      method: "PATCH",
      body: { status: "done" },
    });
    const handedIn = await add("Handed in", due);
    await as(team.internId, `/api/tasks/${handedIn}/submit`, { body: { note: "Done" } });
    expect(await titles(team.internId)).toEqual({ overdue: [], today: [], week: [] });
    expect((await home(team.internId)).toReview).toEqual([]);
    expect((await home(team.adminId)).toReview.map((t) => t.title)).toEqual(["Handed in"]);
    expect((await titles(team.adminId)).today).toEqual(["Someone else's"]);
  });

  it("a member who lost access to a project stops seeing its tasks", async () => {
    const { team, add } = await setUp();
    await add("Theirs", atIst(today, 21, 0));
    await db().run(`DELETE FROM project_access WHERE member_id = '${team.internId}'`);
    expect((await titles(team.internId)).today).toEqual([]);
  });
});

describe("every write marks the team as changed", () => {
  it("covers tasks, the checklist, comments and check-ins", async () => {
    const team = await makeTeam();
    vi.useFakeTimers({ toFake: ["Date"] });
    let clock = Date.now();
    const expectBump = async (name: string, write: () => Promise<Response>) => {
      clock += 1000;
      vi.setSystemTime(clock);
      const res = await write();
      expect(res.status, name).toBeLessThan(300);
      expect(await changedAt(team), name).toBe(clock);
    };

    let id = "";
    await expectBump("create", async () => {
      const res = await as(team.adminId, "/api/tasks", {
        body: { projectId: team.projectA, title: "T" },
      });
      id = ((await res.clone().json()) as { id: string }).id;
      return res;
    });
    const url = `/api/tasks/${id}`;
    await expectBump("update", () =>
      as(team.adminId, url, { method: "PATCH", body: { status: "doing" } }),
    );
    let item = "";
    await expectBump("add item", async () => {
      const res = await as(team.adminId, `${url}/checklist`, { body: { label: "x" } });
      item = ((await res.clone().json()) as { id: string }).id;
      return res;
    });
    await expectBump("tick item", () =>
      as(team.adminId, `${url}/checklist/${item}`, { method: "PATCH", body: { done: true } }),
    );
    await expectBump("delete item", () =>
      as(team.adminId, `${url}/checklist/${item}`, { method: "DELETE", body: {} }),
    );
    await expectBump("comment", () =>
      as(team.adminId, `${url}/comments`, { body: { body: "Hi" } }),
    );
    await expectBump("check-in", () =>
      as(team.adminId, "/api/checkins", { body: { projectId: team.projectA, done: "x" } }),
    );
    await expectBump("archive", () => as(team.adminId, `${url}/archive`, { body: {} }));
  });

  it("a rejected write doesn't", async () => {
    const team = await makeTeam();
    const before = await changedAt(team);
    const res = await as(team.adminId, "/api/tasks", { body: { title: "" } });
    expect(res.status).toBe(400);
    expect(await changedAt(team)).toBe(before);
  });
});

describe("GET /api/me", () => {
  it("gives the team settings and own branches that can() needs", async () => {
    const team = await makeTeam();
    const actor = async (who: string) =>
      ((await (await as(who, "/api/me")).json()) as { actor: unknown }).actor;
    expect(await actor(team.adminId)).toEqual({
      settings: DEFAULT_TEAM_SETTINGS,
      ownBranchIds: [],
    });
    expect(await actor(team.memberId)).toEqual({
      settings: DEFAULT_TEAM_SETTINGS,
      ownBranchIds: [],
    });

    const child = await team.addProject("Child", team.projectA);
    await team.own(team.memberId, team.projectA);
    const lead = (await actor(team.memberId)) as { ownBranchIds: string[] };
    expect([...lead.ownBranchIds].sort()).toEqual([team.projectA, child].sort());
    // Only leads have own branches; an owner of everything doesn't need them.
    await team.own(team.adminId, team.projectB);
    expect(await actor(team.adminId)).toMatchObject({ ownBranchIds: [] });

    await db()
      .update(teams)
      .set({ membersCanAssign: true, membersCanEditPrompts: false })
      .where(eq(teams.id, team.teamId));
    expect(await actor(team.internId)).toEqual({
      settings: {
        membersCanAssign: true,
        membersCanWriteGuides: false,
        membersCanEditPrompts: false,
      },
      ownBranchIds: [],
    });
  });
});

describe("a calendar month's tasks", () => {
  it("dueFrom and dueBefore pick a range, including its start and not its end", async () => {
    const team = await makeTeam();
    const make = (title: string, dueAt: number | null) =>
      create(team.adminId, { projectId: team.projectA, title, dueAt });
    await make("Before", 999);
    await make("Start", 1000);
    await make("Inside", 1500);
    await make("End", 2000);
    await make("No date", null);
    const titles = (await list(team.adminId, "?dueFrom=1000&dueBefore=2000")).map((t) => t.title);
    expect(titles.sort()).toEqual(["Inside", "Start"]);
    expect((await as(team.adminId, "/api/tasks?dueFrom=soon")).status).toBe(400);
  });
});

describe("task numbers (step 1.10)", () => {
  const withPrefix = async (prefix: string) => {
    const team = await makeTeam();
    await db().update(teams).set({ taskPrefix: prefix }).where(eq(teams.id, team.teamId));
    return team;
  };
  const createKeyed = async (who: string, body: Record<string, unknown>) => {
    const res = await as(who, "/api/tasks", { body });
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; key: string };
  };

  it("numbers each team's tasks from 1 and shows them with the team's prefix", async () => {
    const kovaan = await withPrefix("KOV");
    const other = await withPrefix("OTH");
    const first = await createKeyed(kovaan.adminId, { projectId: kovaan.projectA, title: "One" });
    const second = await createKeyed(kovaan.adminId, { projectId: kovaan.projectA, title: "Two" });
    const elsewhere = await createKeyed(other.adminId, { projectId: other.projectA, title: "One" });
    expect([first.key, second.key, elsewhere.key]).toEqual(["KOV-1", "KOV-2", "OTH-1"]);

    const shown = await detail(kovaan.adminId, second.id);
    expect(shown.number).toBe(2);
    expect(shown.key).toBe("KOV-2");
    const listed = (await list(kovaan.adminId)) as unknown as { key: string }[];
    expect(listed.map((task) => task.key).sort()).toEqual(["KOV-1", "KOV-2"]);
  });

  it("a team made before prefixes existed shows TSK", async () => {
    const team = await makeTeam();
    const { key } = await createKeyed(team.adminId, { projectId: team.projectA, title: "T" });
    expect(key).toBe("TSK-1");
  });

  it("20 tasks made at the same moment get 20 different numbers, and the counter ends at 20", async () => {
    const team = await withPrefix("RAC");
    const made = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        createKeyed(team.adminId, { projectId: team.projectA, title: `T${i}` }),
      ),
    );
    const numbers = made.map((task) => Number(task.key.split("-")[1])).sort((a, b) => a - b);
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.taskSeq).toBe(20);
  });

  it("can be fetched by its key, in either case, and works for every task route", async () => {
    const team = await withPrefix("KOV");
    const { id } = await createKeyed(team.adminId, { projectId: team.projectA, title: "By key" });
    const upper = await as(team.adminId, "/api/tasks/KOV-1");
    const lower = await as(team.adminId, "/api/tasks/kov-1");
    expect([upper.status, lower.status]).toEqual([200, 200]);
    expect(((await upper.json()) as TaskDetail).id).toBe(id);
    expect(((await lower.json()) as TaskDetail).id).toBe(id);
    const comment = await as(team.adminId, "/api/tasks/KOV-1/comments", { body: { body: "Hi" } });
    expect(comment.status).toBe(201);
  });

  it("a key is a 404 when it isn't this team's, doesn't exist, is archived or is hidden from you", async () => {
    const team = await withPrefix("KOV");
    const other = await withPrefix("OTH");
    await createKeyed(other.adminId, { projectId: other.projectA, title: "Theirs" });
    const { id } = await createKeyed(team.adminId, { projectId: team.projectB, title: "Hidden" });
    const notFound = async (who: string, key: string) =>
      expect((await as(who, `/api/tasks/${key}`)).status).toBe(404);

    await notFound(team.adminId, "OTH-1"); // another team's prefix
    await notFound(team.adminId, "KOV-99"); // no such number
    await notFound(team.adminId, "KOV-0");
    await notFound(team.adminId, "KOV-1x");
    await notFound(team.adminId, "K-1");
    await notFound(team.internId, "KOV-1"); // project B isn't the intern's
    await as(team.adminId, `/api/tasks/${id}/archive`, { body: {} });
    await notFound(team.adminId, "KOV-1");
  });
});

describe("reviewer and what done looks like (step 1.10)", () => {
  const patch = (who: string, id: string, body: unknown) =>
    as(who, `/api/tasks/${id}`, { method: "PATCH", body });

  it("the reviewer defaults to whoever made the task, and both fields come back", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "Write the guide",
      doneExample: "A page a first-year can follow alone.",
    });
    const shown = await detail(team.adminId, id);
    expect(shown.reviewerId).toBe(team.adminId);
    expect(shown.reviewerName).toBe("Admin");
    expect(shown.doneExample).toBe("A page a first-year can follow alone.");
  });

  it("can be set, changed and cleared by someone who may edit the task", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      reviewerId: team.internId,
    });
    expect((await detail(team.adminId, id)).reviewerId).toBe(team.internId);
    expect((await patch(team.adminId, id, { reviewerId: null, doneExample: "Done" })).status).toBe(
      200,
    );
    const shown = await detail(team.adminId, id);
    expect(shown.reviewerId).toBeNull();
    expect(shown.doneExample).toBe("Done");
    expect((await patch(team.adminId, id, { doneExample: "" })).status).toBe(200);
    expect((await detail(team.adminId, id)).doneExample).toBeNull();
  });

  it("the assignee can't change the reviewer or what done looks like", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      assigneeId: team.internId,
    });
    expect((await patch(team.internId, id, { reviewerId: team.internId })).status).toBe(403);
    expect((await patch(team.internId, id, { doneExample: "Easy" })).status).toBe(403);
  });

  it("the reviewer has to be able to see the task, also after a move", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    // The intern can see project A only.
    expect(
      (
        await as(team.adminId, "/api/tasks", {
          body: { projectId: team.projectB, title: "T", reviewerId: team.internId },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await as(team.adminId, "/api/tasks", {
          body: { projectId: team.projectA, title: "T", reviewerId: other.adminId },
        })
      ).status,
    ).toBe(400);
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      reviewerId: team.internId,
    });
    expect((await patch(team.adminId, id, { projectId: team.projectB })).status).toBe(400);
    expect((await detail(team.adminId, id)).projectId).toBe(team.projectA);
  });
});

describe("every write leaves an audit row (step 1.10)", () => {
  const actions = async (teamId: string, taskId: string) =>
    (
      await db()
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.teamId, teamId), eq(auditLog.targetId, taskId)))
        .orderBy(asc(auditLog.id))
    ).map((row) => ({
      action: row.action,
      actor: row.actorId,
      kind: row.targetKind,
      detail: row.detail,
    }));

  it("covers create, change, checklist, comment and archive, with who did it", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, {
      projectId: team.projectA,
      title: "T",
      assigneeId: team.internId,
    });
    await as(team.internId, `/api/tasks/${id}`, { method: "PATCH", body: { status: "doing" } });
    // Saving the same status again changes nothing, so its row lists no fields.
    await as(team.adminId, `/api/tasks/${id}`, { method: "PATCH", body: { title: "T2" } });
    const item = await as(team.adminId, `/api/tasks/${id}/checklist`, { body: { label: "Step" } });
    const { id: itemId } = (await item.json()) as { id: string };
    await as(team.internId, `/api/tasks/${id}/checklist/${itemId}`, {
      method: "PATCH",
      body: { done: true },
    });
    await as(team.adminId, `/api/tasks/${id}/checklist/${itemId}`, { method: "DELETE" });
    await as(team.internId, `/api/tasks/${id}/comments`, { body: { body: "Done, @Admin" } });
    await as(team.adminId, `/api/tasks/${id}/archive`, { body: {} });

    const rows = await actions(team.teamId, id);
    expect(rows.map((row) => [row.action, row.actor])).toEqual([
      ["task.created", team.adminId],
      ["task.updated", team.internId],
      ["task.updated", team.adminId],
      ["checklist.added", team.adminId],
      ["checklist.updated", team.internId],
      ["checklist.removed", team.adminId],
      ["comment.added", team.internId],
      ["task.archived", team.adminId],
    ]);
    expect(rows.every((row) => row.kind === "task")).toBe(true);
    expect(rows[1]?.detail).toEqual({ fields: ["status"], status: "doing" });
    expect(rows[2]?.detail).toEqual({ fields: ["title"] });
    // Words people wrote stay out of the audit log.
    expect(JSON.stringify(rows)).not.toContain("Done, @Admin");
  });

  it("a refused write leaves none", async () => {
    const team = await makeTeam();
    const id = await create(team.adminId, { projectId: team.projectA, title: "T" });
    expect(
      (await as(team.internId, `/api/tasks/${id}`, { method: "PATCH", body: { title: "No" } }))
        .status,
    ).toBe(403);
    expect((await actions(team.teamId, id)).map((row) => row.action)).toEqual(["task.created"]);
  });
});

describe("Home in the team's own timezone (step 1.10)", () => {
  afterEach(() => vi.useRealTimers());

  async function teamIn(timezone: string, now: number) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const team = await makeTeam();
    await db().update(teams).set({ timezone }).where(eq(teams.id, team.teamId));
    const add = (title: string, dueAt: number) =>
      create(team.adminId, { projectId: team.projectA, title, dueAt, assigneeId: team.internId });
    const titles = async () => {
      const body = await home(team.internId);
      return {
        today: body.today.map((t) => t.title),
        week: body.week.map((t) => t.title),
      };
    };
    return { add, titles };
  }

  it("in New York, a task due 23:30 local is today, though it's tomorrow in UTC", async () => {
    // 10:00 on 10 June 2026 in New York (UTC-4).
    const { add, titles } = await teamIn("America/New_York", Date.UTC(2026, 5, 10, 14, 0));
    await add("Late tonight", Date.UTC(2026, 5, 11, 3, 30)); // 23:30 New York, 03:30 UTC next day
    await add("Just after midnight", Date.UTC(2026, 5, 11, 4, 10)); // 00:10 New York, 11 June
    expect(await titles()).toEqual({ today: ["Late tonight"], week: ["Just after midnight"] });
  });

  it("in Kolkata, the same two instants are both tomorrow", async () => {
    // 19:30 on 10 June 2026 in Kolkata (UTC+5:30).
    const { add, titles } = await teamIn("Asia/Kolkata", Date.UTC(2026, 5, 10, 14, 0));
    await add("Late tonight", Date.UTC(2026, 5, 11, 3, 30)); // 09:00 Kolkata, 11 June
    await add("Just after midnight", Date.UTC(2026, 5, 11, 4, 10));
    expect(await titles()).toEqual({ today: [], week: ["Late tonight", "Just after midnight"] });
  });

  it("the week ends after the 7th local day, even across a clock change", async () => {
    // 12:00 on 1 November 2026 in New York, the day clocks go back an hour.
    const { add, titles } = await teamIn("America/New_York", Date.UTC(2026, 10, 1, 17, 0));
    await add("Last minute of day 7", Date.UTC(2026, 10, 9, 4, 59)); // 23:59 EST on 8 Nov
    await add("Day 8", Date.UTC(2026, 10, 9, 5, 30)); // 00:30 EST on 9 Nov
    expect(await titles()).toEqual({ today: [], week: ["Last minute of day 7"] });
  });
});
