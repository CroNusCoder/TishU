import type { ListNotificationsResponse, NotificationItem } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it, vi } from "vitest";
import { notifications, teams } from "../src/db/schema";
import { notify, notifyAdmins, type Runtime, snippet } from "../src/notify";
import { as, call, db, makeTeam } from "./helpers";
import { googleSignIn } from "./google";

type Team = Awaited<ReturnType<typeof makeTeam>>;

const runtime = (): Runtime => ({ db: db(), keys: {}, waitUntil: () => undefined });

const inbox = async (who: string, filter = "all") => {
  const res = await as(who, `/api/notifications?filter=${filter}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ListNotificationsResponse;
};

const items = async (who: string, filter?: string) =>
  (await inbox(who, filter)).groups.flatMap((g) => g.items);

const unread = async (who: string) =>
  ((await (await as(who, "/api/notifications/unread")).json()) as { unread: number }).unread;

const kinds = async (who: string) => (await items(who)).map((n: NotificationItem) => n.kind);

async function addTask(team: Team, who: string, fields: Record<string, unknown>) {
  const res = await as(who, "/api/tasks", {
    body: { projectId: team.projectA, title: "Draft MCQs", ...fields },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const patch = (who: string, id: string, body: unknown) =>
  as(who, `/api/tasks/${id}`, { method: "PATCH", body });

const comment = (who: string, id: string, body: string) =>
  as(who, `/api/tasks/${id}/comments`, { body: { body } });

describe("task assigned: the assignee, right away", () => {
  it("tells the assignee on create, with a link to the task", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, { assigneeId: team.internId });
    const [note] = await items(team.internId);
    expect(note).toMatchObject({
      kind: "assigned",
      title: "Admin",
      body: 'assigned you "Draft MCQs"',
      link: `/tasks/${id}`,
      readAt: null,
    });
    expect(await items(team.adminId)).toEqual([]);
  });

  it("tells the new assignee when it's reassigned, and nobody when it isn't", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, {});
    expect(await items(team.internId)).toEqual([]);
    await patch(team.adminId, id, { assigneeId: team.internId });
    expect(await kinds(team.internId)).toEqual(["assigned"]);
    // The same assignee again, and other fields, say nothing new.
    await patch(team.adminId, id, { assigneeId: team.internId, title: "New" });
    expect(await kinds(team.internId)).toEqual(["assigned"]);
  });

  it("doesn't tell you about a task you gave yourself", async () => {
    const team = await makeTeam();
    await addTask(team, team.internId, {});
    await addTask(team, team.adminId, { assigneeId: team.adminId });
    expect(await items(team.internId)).toEqual([]);
    expect(await items(team.adminId)).toEqual([]);
  });
});

describe("comments and @mentions", () => {
  it("a comment reaches the assignee and creator, not the author or anyone else", async () => {
    const team = await makeTeam();
    await team.own(team.memberId, team.projectA);
    const other = await team.addMember("Other", "admin");
    const id = await addTask(team, team.memberId, { assigneeId: team.internId });
    const before = (await items(team.internId)).length;

    await comment(team.adminId, id, "Looks good");

    const forAssignee = await items(team.internId);
    expect(forAssignee).toHaveLength(before + 1);
    expect(forAssignee[0]).toMatchObject({
      kind: "comment",
      title: "Admin",
      body: 'on "Draft MCQs": Looks good',
    });
    expect((await items(team.memberId))[0]).toMatchObject({ kind: "comment" });
    expect(await items(team.adminId)).toEqual([]);
    expect(await items(other)).toEqual([]);
  });

  it("the author isn't told about their own comment, even as assignee or creator", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, { assigneeId: team.adminId });
    await comment(team.adminId, id, "Note to self");
    expect(await items(team.adminId)).toEqual([]);
  });

  it("someone mentioned hears about it once, as a mention, not as a comment too", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, { assigneeId: team.internId });
    await team.grant(team.memberId, team.projectA);
    const before = await kinds(team.internId);
    await comment(team.memberId, id, "@Intern please check");
    const after = await items(team.internId);
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({
      kind: "mention",
      title: "Member",
      body: 'mentioned you on "Draft MCQs": @Intern please check',
    });
    // The creator wasn't mentioned, so hears about the comment.
    expect((await items(team.adminId))[0]).toMatchObject({ kind: "comment" });
  });

  it("mentioning yourself sends nothing", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, {});
    await comment(team.adminId, id, "@Admin remember this");
    expect(await items(team.adminId)).toEqual([]);
  });

  it("nobody who can't see the task is told", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, { assigneeId: team.internId });
    await db().run(`DELETE FROM project_access WHERE member_id = '${team.internId}'`);
    await db().delete(notifications).where(eq(notifications.memberId, team.internId));
    await comment(team.adminId, id, "Hello @Intern");
    expect(await items(team.internId)).toEqual([]);
  });

  it("keeps a long comment short", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, { assigneeId: team.internId });
    await comment(team.adminId, id, "x".repeat(500));
    const [note] = await items(team.internId);
    expect((note?.body ?? "").length).toBeLessThan(160);
    expect(note?.body).toContain("…");
  });
});

describe("task started or done: the creator, right away", () => {
  it("tells the creator when the assignee starts and finishes", async () => {
    const team = await makeTeam();
    // No reviewer, so the assignee marks it done themselves (step 1.13).
    const id = await addTask(team, team.adminId, { assigneeId: team.internId, reviewerId: null });
    await patch(team.internId, id, { status: "doing" });
    expect((await items(team.adminId))[0]).toMatchObject({
      kind: "started",
      title: "Intern",
      body: 'started "Draft MCQs"',
    });
    await patch(team.internId, id, { status: "done" });
    expect((await items(team.adminId))[0]).toMatchObject({
      kind: "done",
      body: 'finished "Draft MCQs"',
    });
  });

  it("says nothing when the creator does it, for a reopen, or when nothing changed", async () => {
    const team = await makeTeam();
    const id = await addTask(team, team.adminId, { assigneeId: team.internId });
    await patch(team.adminId, id, { status: "doing" });
    expect(await items(team.adminId)).toEqual([]);
    await patch(team.internId, id, { status: "doing" });
    await patch(team.internId, id, { status: "todo" });
    expect(await items(team.adminId)).toEqual([]);
  });
});

describe("check-in marked blocked: admins, right away", () => {
  it("tells every admin, and nobody else, when someone is blocked", async () => {
    const team = await makeTeam();
    const second = await team.addMember("Second", "admin");
    const res = await as(team.internId, "/api/checkins", {
      body: { projectId: team.projectA, blocked: "Waiting on the question bank" },
    });
    expect(res.status).toBe(201);
    for (const admin of [team.adminId, second]) {
      expect((await items(admin))[0]).toMatchObject({
        kind: "blocked",
        title: "Intern",
        body: "is blocked on Project A: Waiting on the question bank",
      });
    }
    expect(await items(team.memberId)).toEqual([]);
    expect(await items(team.internId)).toEqual([]);
  });

  it("says nothing when not blocked, or for an admin's own check-in", async () => {
    const team = await makeTeam();
    await as(team.internId, "/api/checkins", {
      body: { projectId: team.projectA, done: "Stuff", blocked: "  " },
    });
    expect(await items(team.adminId)).toEqual([]);
    await as(team.adminId, "/api/checkins", {
      body: { projectId: team.projectA, blocked: "Me" },
    });
    expect(await items(team.adminId)).toEqual([]);
  });

  it("editing a check-in that's still blocked about the same thing doesn't repeat it", async () => {
    const team = await makeTeam();
    const post = (blocked: string, done = "x") =>
      as(team.internId, "/api/checkins", { body: { projectId: team.projectA, blocked, done } });
    await post("Same reason");
    await post("Same reason", "more done");
    expect(await items(team.adminId)).toHaveLength(1);
    await post("A new reason");
    expect(await items(team.adminId)).toHaveLength(2);
  });
});

describe("member joined: owners and admins, right away", () => {
  it("tells every admin but not the person who joined or anyone else", async () => {
    const team = await makeTeam();
    const email = `newcomer-${team.teamId.toLowerCase()}@example.com`;
    const newcomer = await team.addMember("Newcomer", "member", "invited", null, email);
    const { session } = await googleSignIn(email);
    expect(session).toBeDefined();
    expect((await items(team.adminId))[0]).toMatchObject({
      kind: "joined",
      title: "Newcomer",
      body: "joined the team",
      link: "/team",
    });
    expect(await items(team.memberId)).toEqual([]);
    expect(await items(newcomer)).toEqual([]);
  });
});

describe("the inbox", () => {
  const add = (team: Team, memberId: string, kind: string, createdAt: number) =>
    db()
      .insert(notifications)
      .values({
        id: ulid(createdAt),
        teamId: team.teamId,
        memberId,
        kind,
        title: kind,
        createdAt,
      });

  it("groups by IST day: 00:10 IST is today though it's still yesterday in UTC", async () => {
    const team = await makeTeam();
    // 09:00 IST on 11 June.
    const now = Date.UTC(2026, 5, 11, 3, 30);
    await add(team, team.adminId, "assigned", Date.UTC(2026, 5, 10, 18, 40));
    await add(team, team.adminId, "comment", Date.UTC(2026, 5, 10, 18, 20));
    await add(team, team.adminId, "done", Date.UTC(2026, 5, 9, 18, 20));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      const { groups } = await inbox(team.adminId);
      expect(groups.map((g) => [g.label, g.items.map((i) => i.kind)])).toEqual([
        ["Today", ["assigned"]],
        ["Yesterday", ["comment"]],
        ["Earlier", ["done"]],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("filters deadlines and updates, and the unread count covers everything", async () => {
    const team = await makeTeam();
    const now = Date.now();
    await add(team, team.adminId, "due_soon", now);
    await add(team, team.adminId, "summary", now + 1);
    await add(team, team.adminId, "missed", now + 2);
    await add(team, team.adminId, "assigned", now + 3);
    expect((await items(team.adminId, "deadlines")).map((n) => n.kind).sort()).toEqual([
      "due_soon",
      "missed",
      "summary",
    ]);
    expect((await items(team.adminId, "updates")).map((n) => n.kind)).toEqual(["assigned"]);
    expect((await inbox(team.adminId, "updates")).unread).toBe(4);
  });

  it("marks one or all read", async () => {
    const team = await makeTeam();
    const now = Date.now();
    await add(team, team.adminId, "assigned", now);
    await add(team, team.adminId, "comment", now + 1);
    await add(team, team.adminId, "done", now + 2);
    expect(await unread(team.adminId)).toBe(3);

    const [first] = await items(team.adminId);
    await as(team.adminId, `/api/notifications/${first?.id}/read`, { body: {} });
    expect(await unread(team.adminId)).toBe(2);
    expect((await items(team.adminId))[0]?.readAt).not.toBeNull();

    await as(team.adminId, "/api/notifications/read-all", { body: {} });
    expect(await unread(team.adminId)).toBe(0);
  });

  it("is private: nobody can read or mark someone else's", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    await add(team, team.adminId, "assigned", Date.now());
    const [note] = await items(team.adminId);

    for (const who of [team.internId, other.adminId]) {
      expect(await items(who)).toEqual([]);
      await as(who, `/api/notifications/${note?.id}/read`, { body: {} });
      await as(who, "/api/notifications/read-all", { body: {} });
    }
    expect((await items(team.adminId))[0]?.readAt).toBeNull();
    expect(await unread(team.adminId)).toBe(1);
  });

  it("rejects a bad filter and needs a session", async () => {
    const team = await makeTeam();
    expect((await as(team.adminId, "/api/notifications?filter=nope")).status).toBe(400);
    expect((await call("/api/notifications")).status).toBe(401);
    expect((await call("/api/notifications/unread")).status).toBe(401);
  });
});

describe("notify()", () => {
  it("drops duplicates and the person who acted, and marks the team as changed", async () => {
    const team = await makeTeam();
    const sent = await notify(
      runtime(),
      {
        teamId: team.teamId,
        actorId: team.adminId,
        memberIds: [team.adminId, team.internId, team.internId, team.memberId],
      },
      { kind: "summary", title: "T" },
      12345,
    );
    expect(sent.sort()).toEqual([team.internId, team.memberId].sort());
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.changedAt).toBe(12345);
  });

  it("handles a whole team at once, which a single insert couldn't", async () => {
    const team = await makeTeam();
    const people = await Promise.all(
      Array.from({ length: 30 }, (_, i) => team.addMember(`P${i}`, "member")),
    );
    const sent = await notify(
      runtime(),
      { teamId: team.teamId, actorId: null, memberIds: people },
      { kind: "summary", title: "T", body: "B", link: "/" },
    );
    expect(sent).toHaveLength(30);
  });

  it("a scheduled alert has no actor, so nobody is left out", async () => {
    const team = await makeTeam();
    const sent = await notify(
      runtime(),
      { teamId: team.teamId, actorId: null, memberIds: [team.adminId] },
      { kind: "nudge", title: "T" },
    );
    expect(sent).toEqual([team.adminId]);
  });

  it("does nothing, and writes nothing, for nobody", async () => {
    const team = await makeTeam();
    const [before] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    await notify(
      runtime(),
      { teamId: team.teamId, actorId: team.adminId, memberIds: [team.adminId] },
      { kind: "done", title: "T" },
      999,
    );
    const [after] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(after?.changedAt).toBe(before?.changedAt);
  });

  it("snippet keeps short text and shortens long text", () => {
    expect(snippet("short")).toBe("short");
    expect(snippet("x".repeat(200))).toHaveLength(120);
  });
});

describe("a notification failure", () => {
  // A database that refuses everything.
  const failing = (): Runtime => ({
    db: new Proxy(db(), {
      get() {
        throw new Error("D1 is down");
      },
    }),
    keys: {},
    waitUntil: () => undefined,
  });

  it("notify() and notifyAdmins() log it and carry on", async () => {
    const team = await makeTeam();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(
      notify(
        failing(),
        { teamId: team.teamId, actorId: null, memberIds: [team.adminId] },
        { kind: "done", title: "T" },
      ),
    ).resolves.toEqual([]);
    await expect(
      notifyAdmins(
        failing(),
        { teamId: team.teamId, actorId: null },
        { kind: "joined", title: "T" },
      ),
    ).resolves.toEqual([]);
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});
