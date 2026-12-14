import {
  handOverResponseSchema,
  type HandoverPlanResponse,
  type HandoverWork,
  istDateTime,
  MAX_HANDOVER_NOTE,
  type WrapUpResponse,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { runCron } from "../src/cron";
import {
  auditLog,
  members,
  notifications,
  projects,
  pushSubscriptions,
  sessions,
  tasks,
} from "../src/db/schema";
import { ulid } from "ulid";
import type { Runtime } from "../src/notify";
import { as, db, errorBody, fetchWorker, makeTeam, signIn } from "./helpers";

/** Step 2.12: the Wrap up card, the handover wizard, the after-end-date fallback, and who can read the note. */

type Team = Awaited<ReturnType<typeof makeTeam>>;

beforeEach(async () => {
  await db().run("DELETE FROM teams");
  await db().run("DELETE FROM cron_runs");
});

const DAY_MS = 24 * 60 * 60 * 1000;

/** The lead owns Project A, where the intern works, so the lead is the intern's lead. */
async function setUp() {
  const team = await makeTeam();
  await team.own(team.memberId, team.projectA);
  return team;
}

async function endsIn(memberId: string, ms: number) {
  await db()
    .update(members)
    .set({ endsOn: Date.now() + ms })
    .where(eq(members.id, memberId));
}

async function taskFor(team: Team, assigneeId: string, title: string, projectId = team.projectA) {
  const res = await as(team.adminId, "/api/tasks", { body: { projectId, title, assigneeId } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const assigneeOf = async (taskId: string) =>
  (await db().select({ a: tasks.assigneeId }).from(tasks).where(eq(tasks.id, taskId)))[0]?.a;

const statusOf = async (memberId: string) =>
  (await db().select({ s: members.status }).from(members).where(eq(members.id, memberId)))[0]?.s;

const noticesFor = (memberId: string) =>
  db()
    .select()
    .from(notifications)
    .where(and(eq(notifications.memberId, memberId), eq(notifications.kind, "assigned")));

const wrapUp = async (who: string) => {
  const res = await as(who, "/api/handover/wrap-up");
  expect(res.status).toBe(200);
  return (await res.json()) as WrapUpResponse;
};

describe("the Wrap up card", () => {
  it("shows to the person and their lead in the last 7 days, listing what they hold", async () => {
    const team = await setUp();
    const taskId = await taskFor(team, team.internId, "Finish the onboarding copy");
    await endsIn(team.internId, 3 * DAY_MS);

    const own = await wrapUp(team.internId);
    expect(own.cards).toHaveLength(1);
    expect(own.cards[0]).toMatchObject({ isYou: true, canEditNote: true });
    expect(own.cards[0]?.openTasks.map((t) => t.id)).toEqual([taskId]);

    const lead = await wrapUp(team.memberId);
    expect(lead.cards.map((c) => c.member.id)).toEqual([team.internId]);
    expect(lead.cards[0]).toMatchObject({ isYou: false, canEditNote: false });

    // The owner leaves it to the lead, and someone unrelated never sees it.
    expect((await wrapUp(team.adminId)).cards).toEqual([]);
    const other = await team.addMember("Other", "member");
    expect((await wrapUp(other)).cards).toEqual([]);
  });

  it("doesn't show more than 7 days out, or after the end date", async () => {
    const team = await setUp();
    await endsIn(team.internId, 8 * DAY_MS);
    expect((await wrapUp(team.internId)).cards).toEqual([]);
    expect((await wrapUp(team.memberId)).cards).toEqual([]);
    await endsIn(team.internId, -DAY_MS);
    expect((await wrapUp(team.memberId)).cards).toEqual([]);
  });

  it("goes to owners and admins for someone with no lead above them", async () => {
    const team = await setUp();
    const loner = await team.addMember("Loner", "member");
    await team.grant(loner, team.projectB);
    await endsIn(loner, 2 * DAY_MS);
    expect((await wrapUp(team.adminId)).cards.map((c) => c.member.id)).toEqual([loner]);
    expect((await wrapUp(team.memberId)).cards).toEqual([]);
  });

  it("shows guests nothing", async () => {
    const team = await setUp();
    const guest = await team.addMember("Guest", "guest");
    await endsIn(team.internId, 2 * DAY_MS);
    expect((await wrapUp(guest)).cards).toEqual([]);
  });
});

describe("the handover note", () => {
  const save = (who: string, memberId: string, md: string) =>
    as(who, `/api/handover/${memberId}/note`, { method: "PUT", body: { md } });
  const read = (who: string, memberId: string) => as(who, `/api/handover/${memberId}`);

  it("is theirs to write and readable by owners, admins and their leads", async () => {
    const team = await setUp();
    const saved = await save(team.internId, team.internId, "Logins are in the **shared vault**.");
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as HandoverWork).note?.md).toBe(
      "Logins are in the **shared vault**.",
    );

    const admin = await team.addMember("Second admin", "admin");
    for (const who of [team.adminId, admin, team.memberId, team.internId]) {
      const res = await read(who, team.internId);
      expect(res.status).toBe(200);
      expect(((await res.json()) as HandoverWork).note?.md).toContain("shared vault");
    }
  });

  it("is hidden from other members, leads elsewhere, guests and other teams", async () => {
    const team = await setUp();
    await save(team.internId, team.internId, "Private notes");
    const otherMember = await team.addMember("Other", "member");
    const otherLead = await team.addMember("Other lead", "lead");
    await team.own(otherLead, team.projectB);
    const guest = await team.addMember("Guest", "guest");
    const elsewhere = await makeTeam("Elsewhere");
    for (const who of [otherMember, otherLead, guest, elsewhere.adminId]) {
      expect((await read(who, team.internId)).status).toBe(404);
      expect((await save(who, team.internId, "Overwritten")).status).toBe(404);
    }
  });

  it("can't be written by a lead who can read it, but an owner can fill it in", async () => {
    const team = await setUp();
    const byLead = await save(team.memberId, team.internId, "Lead's words");
    expect(byLead.status).toBe(403);
    expect(await byLead.json()).toEqual(errorBody("forbidden"));
    expect((await save(team.adminId, team.internId, "Filled in by the owner")).status).toBe(200);
    const row = (await db().select().from(members).where(eq(members.id, team.internId)))[0];
    expect(row?.handoverMd).toBe("Filled in by the owner");
  });

  it("refuses a note that's too long, and clears on an empty one", async () => {
    const team = await setUp();
    expect(
      (await save(team.internId, team.internId, "x".repeat(MAX_HANDOVER_NOTE + 1))).status,
    ).toBe(400);
    await save(team.internId, team.internId, "Something");
    const cleared = await save(team.internId, team.internId, "  ");
    expect(((await cleared.json()) as HandoverWork).note).toBeNull();
  });

  it("returns 404 for guests and unknown ids", async () => {
    const team = await setUp();
    const guest = await team.addMember("Guest", "guest");
    expect((await read(team.adminId, guest)).status).toBe(404);
    expect((await read(team.adminId, "not-an-id")).status).toBe(404);
  });
});

describe("the handover wizard", () => {
  const plan = async (who: string, memberId: string) => {
    const res = await as(who, `/api/members/${memberId}/handover`);
    expect(res.status).toBe(200);
    return (await res.json()) as HandoverPlanResponse;
  };
  const handOver = (who: string, memberId: string, body: Record<string, unknown>) =>
    as(who, `/api/members/${memberId}/handover`, { body });

  it("lists what they hold and who may take each piece", async () => {
    const team = await setUp();
    const taskId = await taskFor(team, team.internId, "Write the FAQ");
    const branch = await team.addProject("Docs", team.projectA);
    await team.own(team.internId, branch);
    const view = await plan(team.adminId, team.internId);
    expect(view.openTasks.map((t) => t.id)).toEqual([taskId]);
    expect(view.branches.map((b) => b.id)).toEqual([branch]);
    const candidates = view.taskCandidates[team.projectA]?.map((p) => p.id) ?? [];
    expect(candidates).toContain(team.memberId);
    expect(candidates).toContain(team.adminId);
    expect(candidates).not.toContain(team.internId);
    expect(view.branchCandidates.map((p) => p.id)).not.toContain(team.internId);
  });

  it("one person for all: moves everything, ends them now and tells the receiver once", async () => {
    const team = await setUp();
    const first = await taskFor(team, team.internId, "First");
    const second = await taskFor(team, team.internId, "Second");
    const device = await signIn(team.internId);
    await db().insert(pushSubscriptions).values({
      id: ulid(),
      teamId: team.teamId,
      memberId: team.internId,
      sessionId: device.row.id,
      platform: "web",
      endpoint: "https://push.example.test/abc",
      createdAt: Date.now(),
    });
    const res = await handOver(team.adminId, team.internId, {
      action: "end",
      tasks: [first, second].map((taskId) => ({ taskId, toId: team.memberId })),
    });
    expect(res.status).toBe(200);
    const body = handOverResponseSchema.parse(await res.json());
    expect(body).toMatchObject({ moved: 2, left: 0 });
    expect(body.member.status).toBe("ended");
    expect(await assigneeOf(first)).toBe(team.memberId);
    expect(await assigneeOf(second)).toBe(team.memberId);
    expect(await noticesFor(team.memberId)).toHaveLength(1);
    const audits = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.action, "task.handed_over")));
    expect(audits).toHaveLength(2);
    // Gate C: ending them signs them out everywhere and stops their notifications.
    expect(await db().select().from(sessions).where(eq(sessions.memberId, team.internId))).toEqual(
      [],
    );
    expect(
      await db()
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.memberId, team.internId)),
    ).toEqual([]);
  });

  it("one by one: each goes where chosen, and anything left stays with them", async () => {
    const team = await setUp();
    const toLead = await taskFor(team, team.internId, "To the lead");
    const toOwner = await taskFor(team, team.internId, "To the owner");
    const kept = await taskFor(team, team.internId, "Left for now");
    const res = await handOver(team.adminId, team.internId, {
      action: "end",
      tasks: [
        { taskId: toLead, toId: team.memberId },
        { taskId: toOwner, toId: team.adminId },
      ],
    });
    expect(res.status).toBe(200);
    expect(handOverResponseSchema.parse(await res.json())).toMatchObject({ moved: 2, left: 1 });
    expect(await assigneeOf(toLead)).toBe(team.memberId);
    expect(await assigneeOf(toOwner)).toBe(team.adminId);
    expect(await assigneeOf(kept)).toBe(team.internId);
  });

  it("revoke: moves the chosen work and revokes, which can still be undone", async () => {
    const team = await setUp();
    const taskId = await taskFor(team, team.internId, "Handed on");
    // Signed in on a phone and a laptop: revoking signs them out of both (Gate C).
    const devices = [await signIn(team.internId), await signIn(team.internId)];
    const res = await handOver(team.adminId, team.internId, {
      action: "revoke",
      tasks: [{ taskId, toId: team.memberId }],
    });
    expect(res.status).toBe(200);
    expect(await statusOf(team.internId)).toBe("revoked");
    expect(await db().select().from(sessions).where(eq(sessions.memberId, team.internId))).toEqual(
      [],
    );
    for (const device of devices) {
      const after = await fetchWorker("https://tishu.test/api/me", {
        headers: { authorization: `Bearer ${device.token}` },
      });
      expect(after.status).toBe(401);
    }
    expect(await assigneeOf(taskId)).toBe(team.memberId);
    expect(
      (await as(team.adminId, `/api/members/${team.internId}/restore`, { body: {} })).status,
    ).toBe(200);
    expect(await statusOf(team.internId)).toBe("active");
  });

  it("moves reviews and branches", async () => {
    const team = await setUp();
    // The lead reviews the intern's hand-in, then the lead leaves.
    const taskId = await taskFor(team, team.internId, "Needs review");
    await db()
      .update(tasks)
      .set({ reviewerId: team.memberId, status: "submitted" })
      .where(eq(tasks.id, taskId));
    const branch = await team.addProject("Sub", team.projectA);
    await team.own(team.memberId, branch);
    const res = await handOver(team.adminId, team.memberId, {
      action: "end",
      reviews: [{ taskId, toId: team.adminId }],
      branches: [
        { projectId: team.projectA, toId: team.adminId },
        { projectId: branch, toId: team.adminId },
      ],
    });
    expect(res.status).toBe(200);
    const row = (await db().select().from(tasks).where(eq(tasks.id, taskId)))[0];
    expect(row?.reviewerId).toBe(team.adminId);
    const owners = await db()
      .select({ id: projects.id, owner: projects.ownerMemberId })
      .from(projects)
      .where(eq(projects.teamId, team.teamId));
    expect(owners.find((p) => p.id === branch)?.owner).toBe(team.adminId);
    expect(owners.find((p) => p.id === team.projectA)?.owner).toBe(team.adminId);
  });

  it("refuses picks that don't fit, and moves nothing", async () => {
    const team = await setUp();
    const taskId = await taskFor(team, team.internId, "Stays put");
    // Someone who can't see Project A can't take its task.
    const outsider = await team.addMember("Outsider", "member");
    const guest = await team.addMember("Guest", "guest");
    const notTheirs = await taskFor(team, team.memberId, "The lead's own");
    for (const tasksBody of [
      [{ taskId, toId: outsider }],
      [{ taskId, toId: guest }],
      [{ taskId, toId: team.internId }],
      [{ taskId: notTheirs, toId: team.adminId }],
    ]) {
      const res = await handOver(team.adminId, team.internId, { action: "end", tasks: tasksBody });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(errorBody("bad_handover"));
    }
    const branchPick = await handOver(team.adminId, team.internId, {
      action: "end",
      branches: [{ projectId: team.projectA, toId: team.adminId }],
    });
    expect(branchPick.status).toBe(400);
    expect(await assigneeOf(taskId)).toBe(team.internId);
    expect(await statusOf(team.internId)).toBe("active");
  });

  it("is for owners and admins only, within the team, and never on themselves or an owner above them", async () => {
    const team = await setUp();
    expect((await as(team.memberId, `/api/members/${team.internId}/handover`)).status).toBe(404);
    expect((await handOver(team.memberId, team.internId, { action: "end" })).status).toBe(404);
    const elsewhere = await makeTeam("Elsewhere");
    expect((await as(elsewhere.adminId, `/api/members/${team.internId}/handover`)).status).toBe(
      404,
    );
    expect((await handOver(elsewhere.adminId, team.internId, { action: "end" })).status).toBe(404);
    const admin = await team.addMember("Admin two", "admin");
    expect((await handOver(admin, team.adminId, { action: "end" })).status).toBe(403);
    expect((await handOver(team.adminId, team.adminId, { action: "end" })).status).toBe(409);
    expect(await statusOf(team.adminId)).toBe("active");
  });

  it("refuses ending someone who already left", async () => {
    const team = await setUp();
    const gone = await team.addMember("Gone", "member", "ended");
    const res = await handOver(team.adminId, gone, { action: "end" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual(errorBody("already_ended"));
  });
});

describe("after the end date", () => {
  const runtime = (): Runtime & { pending: Promise<unknown>[] } => {
    const pending: Promise<unknown>[] = [];
    return { db: db(), keys: {}, waitUntil: (work) => pending.push(work), pending };
  };
  const NOW = istDateTime("2026-06-10", "09:00");

  async function run(now = NOW) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      await runCron(runtime(), now);
    } finally {
      vi.useRealTimers();
    }
  }

  it("gives unassigned work to the branch owner, who is told", async () => {
    const team = await setUp();
    await team.grant(team.internId, team.projectB);
    const inA = await taskFor(team, team.internId, "In Project A");
    const inB = await taskFor(team, team.internId, "In Project B", team.projectB);
    await db()
      .update(members)
      .set({ endsOn: NOW - DAY_MS })
      .where(eq(members.id, team.internId));
    await run();
    expect(await statusOf(team.internId)).toBe("ended");
    // Project A's owner is the lead; Project B has none, so the longest-serving owner takes it.
    expect(await assigneeOf(inA)).toBe(team.memberId);
    expect(await assigneeOf(inB)).toBe(team.adminId);
    expect(await noticesFor(team.memberId)).toHaveLength(1);
    expect(await noticesFor(team.adminId)).toHaveLength(1);
  });

  it("goes up the tree past people who have left, and hands their branches upward", async () => {
    const team = await setUp();
    const sub = await team.addProject("Sub", team.projectA);
    const leaver = await team.addMember("Leaver", "lead", "ended", NOW - DAY_MS);
    await team.own(leaver, sub);
    await team.grant(team.internId, sub);
    const inSub = await taskFor(team, team.internId, "In Sub", sub);
    await db().update(tasks).set({ assigneeId: leaver }).where(eq(tasks.id, inSub));
    await run();
    expect(await assigneeOf(inSub)).toBe(team.memberId);
    const [row] = await db().select().from(projects).where(eq(projects.id, sub));
    expect(row?.ownerMemberId).toBe(team.memberId);
  });

  it("leaves work with someone revoked before their end date", async () => {
    const team = await setUp();
    const taskId = await taskFor(team, team.internId, "Kept");
    await db()
      .update(members)
      .set({ status: "revoked", statusBeforeRevoke: "active", endsOn: NOW + 5 * DAY_MS })
      .where(eq(members.id, team.internId));
    await run();
    expect(await assigneeOf(taskId)).toBe(team.internId);
  });

  it("moves nothing for people still on the team", async () => {
    const team = await setUp();
    const taskId = await taskFor(team, team.internId, "Still mine");
    await run();
    expect(await assigneeOf(taskId)).toBe(team.internId);
    expect(await noticesFor(team.memberId)).toHaveLength(0);
  });
});
