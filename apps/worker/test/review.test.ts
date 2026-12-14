import { type HomeResponse, TASK_STATUSES, type TaskDetail, type TaskStatus } from "@tishu/shared";
import { and, desc, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, notifications, projectAccess, reminders, tasks } from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

/** The admin makes a task for the intern; the admin reviews it unless told otherwise. */
async function addTask(team: Team, extra: Record<string, unknown> = {}) {
  const res = await as(team.adminId, "/api/tasks", {
    body: { projectId: team.projectA, title: "Arrays set", assigneeId: team.internId, ...extra },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const detail = async (who: string, id: string) => {
  const res = await as(who, `/api/tasks/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as TaskDetail;
};

const submit = (who: string, id: string, body: unknown = { note: "Done, see the PR" }) =>
  as(who, `/api/tasks/${id}/submit`, { body });

const review = (who: string, id: string, body: unknown) =>
  as(who, `/api/tasks/${id}/review`, { body });

const approve = (who: string, id: string) => review(who, id, { decision: "approved" });
const askChanges = (who: string, id: string, note = "Add the edge cases") =>
  review(who, id, { decision: "changes_requested", note });

const move = (who: string, id: string, status: TaskStatus) =>
  as(who, `/api/tasks/${id}`, { method: "PATCH", body: { status } });

/** Puts a task straight into a status, to test the moves out of it. */
const force = (id: string, status: TaskStatus) =>
  db().update(tasks).set({ status }).where(eq(tasks.id, id));

const latestNotice = async (memberId: string) => {
  const [row] = await db()
    .select()
    .from(notifications)
    .where(eq(notifications.memberId, memberId))
    .orderBy(desc(notifications.id))
    .limit(1);
  return row;
};

describe("the review loop, end to end", () => {
  it("submit, ask for changes, submit again, approve", async () => {
    const team = await makeTeam();
    const id = await addTask(team, { checklist: ["Write it", "Test it"] });
    expect((await move(team.internId, id, "doing")).status).toBe(200);

    const first = await submit(team.internId, id, {
      note: "First go",
      links: ["https://github.com/lab/arrays/pull/1"],
    });
    expect(first.status).toBe(200);
    // Two checklist items unticked: a warning, not a block.
    expect(await first.json()).toEqual({ round: 1, uncheckedItems: 2 });
    expect((await detail(team.adminId, id)).status).toBe("submitted");
    expect(await latestNotice(team.adminId)).toMatchObject({
      kind: "submitted",
      body: 'handed in "Arrays set" for review',
    });

    expect((await askChanges(team.adminId, id)).status).toBe(200);
    let task = await detail(team.internId, id);
    expect(task.status).toBe("changes_requested");
    expect(await latestNotice(team.internId)).toMatchObject({
      kind: "reviewed",
      body: 'asked for changes on "Arrays set"',
    });

    expect((await move(team.internId, id, "doing")).status).toBe(200);
    const second = await submit(team.internId, id, { note: "Edge cases added" });
    expect(await second.json()).toMatchObject({ round: 2 });

    const approved = await approve(team.adminId, id);
    expect(approved.status).toBe(200);
    expect(await approved.json()).toEqual({ status: "done", acceptedFirstTime: false });

    task = await detail(team.internId, id);
    expect(task.status).toBe("done");
    expect(task.doneAt).not.toBeNull();
    expect(task.review.acceptedFirstTime).toBe(false);
    expect(
      task.review.history.map((s) => [s.round, s.memberName, s.note, s.review?.decision]),
    ).toEqual([
      [1, "Intern", "First go", "changes_requested"],
      [2, "Intern", "Edge cases added", "approved"],
    ]);
    expect(task.review.history[0]?.links).toEqual(["https://github.com/lab/arrays/pull/1"]);
    expect(task.review.history[0]?.review).toMatchObject({
      reviewerName: "Admin",
      note: "Add the edge cases",
    });
    expect(await latestNotice(team.internId)).toMatchObject({
      kind: "reviewed",
      body: 'approved "Arrays set"',
    });

    const actions = await db()
      .select({ action: auditLog.action, detail: auditLog.detail })
      .from(auditLog)
      .where(and(eq(auditLog.targetId, id), eq(auditLog.teamId, team.teamId)));
    expect(
      actions.filter((a) => a.action === "task.submitted" || a.action === "task.reviewed"),
    ).toEqual([
      { action: "task.submitted", detail: { round: 1, links: 1 } },
      { action: "task.reviewed", detail: { decision: "changes_requested", round: 1 } },
      { action: "task.submitted", detail: { round: 2, links: 0 } },
      { action: "task.reviewed", detail: { decision: "approved", round: 2 } },
    ]);
  });

  it("approval on the first round records accepted_first_time", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    await submit(team.internId, id);
    const res = await approve(team.adminId, id);
    expect(await res.json()).toEqual({ status: "done", acceptedFirstTime: true });
    expect((await detail(team.adminId, id)).review.acceptedFirstTime).toBe(true);
  });

  it("keeps the first approval's answer when the work is reopened and approved again", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    await submit(team.internId, id);
    await approve(team.adminId, id);
    expect((await move(team.adminId, id, "doing")).status).toBe(200);
    await submit(team.internId, id);
    expect(await (await approve(team.adminId, id)).json()).toEqual({
      status: "done",
      acceptedFirstTime: true,
    });
  });

  it("is null until the work is approved", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    await submit(team.internId, id);
    await askChanges(team.adminId, id);
    expect((await detail(team.adminId, id)).review.acceptedFirstTime).toBeNull();
  });
});

describe("every plain status move, through PATCH", () => {
  const pairs = TASK_STATUSES.flatMap((from) =>
    TASK_STATUSES.filter((to) => to !== from).map((to) => [from, to] as [TaskStatus, TaskStatus]),
  );
  const workerMay = new Set([
    "todo>doing",
    "doing>todo",
    "changes_requested>doing",
    "changes_requested>todo",
  ]);
  const viaOwnRequest = (to: TaskStatus) => to === "submitted" || to === "changes_requested";

  it.each(pairs)("the assignee, with a reviewer: %s to %s", async (from, to) => {
    const team = await makeTeam();
    const id = await addTask(team);
    await force(id, from);
    const res = await move(team.internId, id, to);
    expect(res.status).toBe(workerMay.has(`${from}>${to}`) ? 200 : 409);
    expect((await detail(team.adminId, id)).status).toBe(res.status === 200 ? to : from);
  });

  it.each(pairs)("the reviewer: %s to %s", async (from, to) => {
    const team = await makeTeam();
    const id = await addTask(team);
    await force(id, from);
    expect((await move(team.adminId, id, to)).status).toBe(viaOwnRequest(to) ? 409 : 200);
  });

  it.each(pairs)("the assignee, with no reviewer: %s to %s", async (from, to) => {
    const team = await makeTeam();
    const id = await addTask(team, { reviewerId: null });
    await force(id, from);
    expect((await move(team.internId, id, to)).status).toBe(viaOwnRequest(to) ? 409 : 200);
  });

  it("setting done records when, and reopening clears it", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    await move(team.adminId, id, "done");
    expect((await detail(team.adminId, id)).doneAt).not.toBeNull();
    await move(team.adminId, id, "doing");
    expect((await detail(team.adminId, id)).doneAt).toBeNull();
  });

  it("someone who can't see the task gets a 404, and someone with no say a 403", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    // The lead has no branch and no access to project A.
    expect((await move(team.memberId, id, "doing")).status).toBe(404);
    const other = await team.addMember("Other intern", "member");
    await team.grant(other, team.projectA);
    expect((await move(other, id, "doing")).status).toBe(403);
  });
});

describe("handing in", () => {
  it("only the assignee hands in", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    expect((await submit(team.adminId, id)).status).toBe(403);
    const other = await team.addMember("Other intern", "member");
    await team.grant(other, team.projectA);
    expect((await submit(other, id)).status).toBe(403);
    expect((await detail(team.adminId, id)).status).toBe("todo");
  });

  it("works from to do, in progress and changes asked, and nowhere else", async () => {
    for (const from of TASK_STATUSES) {
      const team = await makeTeam();
      const id = await addTask(team);
      await force(id, from);
      const allowed = from === "todo" || from === "doing" || from === "changes_requested";
      expect((await submit(team.internId, id)).status, from).toBe(allowed ? 200 : 409);
    }
  });

  it("isn't there when nobody reviews the task", async () => {
    const team = await makeTeam();
    const id = await addTask(team, { reviewerId: null });
    const res = await submit(team.internId, id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "no_reviewer" });
    const task = await detail(team.internId, id);
    expect(task.review).toMatchObject({ needed: false, canSubmit: false, canReview: false });
  });

  it("refuses links that aren't https, more than ten links, and an empty hand-in", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    for (const body of [
      { links: ["javascript:alert(1)"] },
      { links: ["http://example.com"] },
      { links: Array.from({ length: 11 }, (_, i) => `https://a.dev/${i}`) },
      {},
      { note: "  " },
    ]) {
      expect((await submit(team.internId, id, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("stops the deadline reminders, and asking for changes starts them again", async () => {
    const team = await makeTeam();
    const id = await addTask(team, { dueAt: Date.now() + 2 * 24 * 3600_000 });
    const pending = () =>
      db()
        .select({ kind: reminders.kind })
        .from(reminders)
        .where(and(eq(reminders.taskId, id), isNull(reminders.sentAt)));
    expect((await pending()).length).toBeGreaterThan(0);
    await submit(team.internId, id);
    expect(await pending()).toEqual([]);
    await askChanges(team.adminId, id);
    expect((await pending()).length).toBeGreaterThan(0);
  });

  it("tells the assignee the rest of the checklist is still open, and nothing else", async () => {
    const team = await makeTeam();
    const id = await addTask(team, { checklist: ["One"] });
    const task = await detail(team.internId, id);
    const item = task.checklist[0];
    await as(team.internId, `/api/tasks/${id}/checklist/${item?.id}`, {
      method: "PATCH",
      body: { done: true },
    });
    expect(await (await submit(team.internId, id)).json()).toEqual({ round: 1, uncheckedItems: 0 });
  });
});

describe("who may review", () => {
  it("the named reviewer, even a member with no other rights on the task", async () => {
    const team = await makeTeam();
    const peer = await team.addMember("Peer", "member");
    await team.grant(peer, team.projectA);
    const id = await addTask(team, { reviewerId: peer });
    await submit(team.internId, id);
    expect((await detail(peer, id)).review.canReview).toBe(true);
    expect((await approve(peer, id)).status).toBe(200);
  });

  it("an owner or admin, and a lead in their own branch, though someone else is named", async () => {
    const team = await makeTeam();
    await team.own(team.memberId, team.projectA);
    const id = await addTask(team);
    await submit(team.internId, id);
    expect((await askChanges(team.memberId, id)).status).toBe(200);
  });

  it("not the assignee, another member, or a lead outside their branch", async () => {
    const team = await makeTeam();
    const other = await team.addMember("Other intern", "member");
    await team.grant(other, team.projectA);
    await team.grant(team.memberId, team.projectA);
    const id = await addTask(team);
    await submit(team.internId, id);
    for (const who of [team.internId, other, team.memberId]) {
      expect((await approve(who, id)).status).toBe(403);
      expect((await detail(who, id)).review.canReview).toBe(false);
    }
    expect((await detail(team.adminId, id)).status).toBe("submitted");
  });

  it("not a guest, even when named", async () => {
    const team = await makeTeam();
    const guest = await team.addMember("Guest", "guest");
    await team.grant(guest, team.projectA);
    // Named before they became a guest; the database allows it, the rules don't.
    const id = await addTask(team);
    await db().update(tasks).set({ reviewerId: guest }).where(eq(tasks.id, id));
    await submit(team.internId, id);
    expect((await approve(guest, id)).status).toBe(403);
  });

  it("only while the work is waiting for review", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    for (const from of TASK_STATUSES.filter((s) => s !== "submitted")) {
      await force(id, from);
      expect((await approve(team.adminId, id)).status, from).toBe(409);
    }
  });

  it("answers each hand-in once: a second answer is refused", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    await submit(team.internId, id);
    await approve(team.adminId, id);
    // Back in review without a new hand-in, as if two reviewers loaded it at once.
    await force(id, "submitted");
    const res = await askChanges(team.adminId, id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "already_reviewed" });
    expect((await detail(team.adminId, id)).status).toBe("submitted");
  });

  it("asking for changes needs a note", async () => {
    const team = await makeTeam();
    const id = await addTask(team);
    await submit(team.internId, id);
    expect((await review(team.adminId, id, { decision: "changes_requested" })).status).toBe(400);
  });
});

describe("another team's task", () => {
  it("is a 404 for handing in and reviewing", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const id = await addTask(team);
    await submit(team.internId, id);
    expect((await submit(other.internId, id)).status).toBe(404);
    expect((await approve(other.adminId, id)).status).toBe(404);
  });
});

describe("Home's To review list", () => {
  it("lists work waiting on you as the named reviewer, and drops it once answered", async () => {
    const team = await makeTeam();
    const peer = await team.addMember("Peer", "member");
    await team.grant(peer, team.projectA);
    const mine = await addTask(team, { title: "For the admin" });
    const theirs = await addTask(team, { title: "For the peer", reviewerId: peer });
    await submit(team.internId, mine);
    await submit(team.internId, theirs);
    const toReview = async (who: string) =>
      ((await (await as(who, "/api/home")).json()) as HomeResponse).toReview.map((t) => t.title);
    expect(await toReview(team.adminId)).toEqual(["For the admin"]);
    expect(await toReview(peer)).toEqual(["For the peer"]);
    expect(await toReview(team.internId)).toEqual([]);
    await approve(team.adminId, mine);
    expect(await toReview(team.adminId)).toEqual([]);
  });

  it("leaves out work in a project you can no longer see", async () => {
    const team = await makeTeam();
    const peer = await team.addMember("Peer", "member");
    await team.grant(peer, team.projectA);
    const id = await addTask(team, { reviewerId: peer });
    await submit(team.internId, id);
    await db().delete(projectAccess).where(eq(projectAccess.memberId, peer));
    const res = await as(peer, "/api/home");
    expect(((await res.json()) as HomeResponse).toReview).toEqual([]);
  });
});
