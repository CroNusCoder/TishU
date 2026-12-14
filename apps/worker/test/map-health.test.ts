import {
  addDays,
  type ProjectNode,
  projectTreeResponseSchema,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import { checkins, comments, members, tasks } from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

// Step 1.15: health on every branch of the map, and what else each box says.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TZ = "Asia/Kolkata"; // makeTeam's default
type Team = Awaited<ReturnType<typeof makeTeam>>;

async function addTask(
  team: Team,
  projectId: string,
  fields: {
    status?: "todo" | "doing" | "submitted" | "done";
    dueAt?: number | null;
    assigneeId?: string;
    updatedAt?: number;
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

async function addCheckin(
  team: Team,
  memberId: string,
  projectId: string,
  day: string,
  fields: { isBlocked?: boolean; createdAt?: number } = {},
) {
  await db()
    .insert(checkins)
    .values({
      id: ulid(),
      teamId: team.teamId,
      memberId,
      projectId,
      day,
      done: "Did things",
      blocked: fields.isBlocked ? "Waiting on access" : null,
      isBlocked: fields.isBlocked ?? false,
      createdAt: fields.createdAt ?? Date.now(),
    });
}

async function treeFor(memberId: string) {
  const res = await as(memberId, "/api/projects/tree");
  expect(res.status).toBe(200);
  return projectTreeResponseSchema.parse(await res.json()).roots;
}

function find(nodes: ProjectNode[], id: string): ProjectNode {
  for (const node of nodes) {
    if (node.id === id) return node;
    try {
      return find(node.children, id);
    } catch {
      // keep looking
    }
  }
  throw new Error(`${id} isn't on the map`);
}

/** root > labs > (coding, electronics) */
async function makeTree() {
  const team = await makeTeam();
  const root = await team.addProject("KovaanOS");
  const labs = await team.addProject("Labs", root);
  const coding = await team.addProject("Coding Lab", labs);
  const electronics = await team.addProject("Electronics Lab", labs);
  return { team, root, labs, coding, electronics };
}

describe("step 1.15: each health rule, from the tree", () => {
  it("grey with nothing open; green with open work that moved recently", async () => {
    const { team, coding, electronics } = await makeTree();
    await addTask(team, coding, { status: "done" });
    await addTask(team, electronics, { dueAt: Date.now() + DAY });
    const roots = await treeFor(team.adminId);
    expect(find(roots, coding).health).toEqual({
      level: "grey",
      reason: { kind: "nothing_open" },
      from: null,
    });
    expect(find(roots, electronics).health).toEqual({
      level: "green",
      reason: { kind: "on_track", open: 1 },
      from: null,
    });
  });

  it("red for a task more than 48 hours overdue; amber for one less late", async () => {
    const { team, coding, electronics } = await makeTree();
    await addTask(team, coding, { dueAt: Date.now() - 49 * HOUR });
    await addTask(team, electronics, { dueAt: Date.now() - 47 * HOUR });
    // Done work is never overdue.
    await addTask(team, electronics, { dueAt: Date.now() - 30 * DAY, status: "done" });
    const roots = await treeFor(team.adminId);
    expect(find(roots, coding).health).toMatchObject({
      level: "red",
      reason: { kind: "long_overdue", count: 1 },
    });
    expect(find(roots, electronics).health).toMatchObject({
      level: "amber",
      reason: { kind: "overdue", count: 1 },
    });
  });

  it("red for a blocked check-in from today or yesterday that nobody cleared; not for an older or cleared one", async () => {
    const { team, coding, electronics, labs } = await makeTree();
    const today = zonedDay(Date.now(), TZ);
    const asha = await team.addMember("Asha", "member");
    const bilal = await team.addMember("Bilal", "member");
    const chen = await team.addMember("Chen", "member");
    await addCheckin(team, asha, coding, addDays(today, -1), { isBlocked: true });
    // Cleared: still has words, no flag.
    await addCheckin(team, bilal, electronics, today, { isBlocked: false });
    // Two days ago is history.
    await addCheckin(team, chen, labs, addDays(today, -2), { isBlocked: true });
    const roots = await treeFor(team.adminId);
    expect(find(roots, coding).health).toMatchObject({
      level: "red",
      reason: { kind: "blocked", count: 1 },
    });
    expect(find(roots, electronics).health.level).toBe("grey");
    // Labs itself is grey, but shows Coding Lab's red, and says where it comes from.
    expect(find(roots, labs).health).toEqual({
      level: "red",
      reason: { kind: "blocked", count: 1 },
      from: { id: coding, name: "Coding Lab" },
    });
  });

  it("amber for open work with no task update, comment or check-in for 5 days", async () => {
    const { team, coding, electronics, labs } = await makeTree();
    const old = Date.now() - 6 * DAY;
    await addTask(team, coding, { updatedAt: old });
    // A comment keeps it moving.
    const talked = await addTask(team, electronics, { updatedAt: old });
    await db()
      .insert(comments)
      .values({
        id: ulid(),
        teamId: team.teamId,
        taskId: talked,
        authorId: team.adminId,
        body: "Any news?",
        createdAt: Date.now() - DAY,
      });
    // So does a check-in on the project.
    await addTask(team, labs, { updatedAt: old });
    await addCheckin(team, team.internId, labs, zonedDay(Date.now(), TZ));

    const roots = await treeFor(team.adminId);
    expect(find(roots, coding).health).toMatchObject({
      level: "amber",
      reason: { kind: "quiet", lastActivityAt: old },
    });
    expect(find(roots, electronics).health.level).toBe("green");
    // Labs' own work moved; its roll-up still shows Coding Lab going quiet.
    expect(find(roots, labs).health).toMatchObject({
      level: "amber",
      reason: { kind: "quiet" },
      from: { id: coding, name: "Coding Lab" },
    });
  });

  it("amber when someone finishing within 7 days still has open tasks on the branch", async () => {
    const { team, coding, electronics } = await makeTree();
    const today = zonedDay(Date.now(), TZ);
    const leaving = await team.addMember("Leaving Soon", "member");
    const later = await team.addMember("Staying On", "member");
    await db()
      .update(members)
      .set({ endsOn: zonedDaySpan(addDays(today, 7), TZ).end })
      .where(eq(members.id, leaving));
    await db()
      .update(members)
      .set({ endsOn: zonedDaySpan(addDays(today, 8), TZ).end })
      .where(eq(members.id, later));
    await addTask(team, coding, { assigneeId: leaving, dueAt: Date.now() + DAY });
    await addTask(team, electronics, { assigneeId: later, dueAt: Date.now() + DAY });
    // Finished work doesn't count.
    await addTask(team, electronics, { assigneeId: leaving, status: "done" });

    const roots = await treeFor(team.adminId);
    expect(find(roots, coding).health).toMatchObject({
      level: "amber",
      reason: { kind: "ending", name: "Leaving Soon" },
    });
    expect(find(roots, electronics).health.level).toBe("green");
  });

  it("a parent shows the worst of itself and its children, with green counting the whole branch", async () => {
    const { team, root, labs, coding, electronics } = await makeTree();
    await addTask(team, root, { dueAt: Date.now() - HOUR });
    await addTask(team, coding, { dueAt: Date.now() + DAY });
    await addTask(team, electronics, { dueAt: Date.now() + DAY });
    const roots = await treeFor(team.adminId);
    expect(find(roots, labs).health).toEqual({
      level: "green",
      reason: { kind: "on_track", open: 2 },
      from: null,
    });
    // Its own overdue task beats the green below it.
    expect(find(roots, root).health).toEqual({
      level: "amber",
      reason: { kind: "overdue", count: 1 },
      from: null,
    });
  });

  it("a member's map shows the health of their own projects only", async () => {
    const { team, labs, coding, electronics } = await makeTree();
    await team.grant(team.internId, coding);
    await addTask(team, coding, { dueAt: Date.now() + DAY });
    await addTask(team, electronics, { dueAt: Date.now() - 5 * DAY });
    const roots = await treeFor(team.internId);
    expect(find(roots, labs).health.level).toBe("green");
    expect(() => find(roots, electronics)).toThrow();
    // Owners still see the red.
    expect(find(await treeFor(team.adminId), labs).health.level).toBe("red");
  });
});

describe("step 1.15: what else each box says", () => {
  it("who is in charge, the next deadline that isn't overdue yet, and what waits for review", async () => {
    const { team, root, labs, coding, electronics } = await makeTree();
    await team.own(team.memberId, labs);
    const soon = Date.now() + 2 * HOUR;
    await addTask(team, coding, { dueAt: Date.now() - HOUR });
    await addTask(team, coding, { dueAt: soon });
    await addTask(team, electronics, { dueAt: Date.now() + DAY });
    await addTask(team, electronics, { dueAt: Date.now() - 2 * HOUR, status: "done" });
    await addTask(team, electronics, { status: "submitted" });
    const roots = await treeFor(team.adminId);
    expect(find(roots, labs)).toMatchObject({
      ownerMemberId: team.memberId,
      ownerName: "Member",
      nextDueAt: soon,
      toReview: 1,
    });
    expect(find(roots, coding)).toMatchObject({ ownerName: null, nextDueAt: soon, toReview: 0 });
    expect(find(roots, root)).toMatchObject({ nextDueAt: soon, toReview: 1 });
  });

  it("flags a branch where exactly one person has tasks or access", async () => {
    const { team, labs, coding, electronics, root } = await makeTree();
    const asha = await team.addMember("Asha", "member");
    const bilal = await team.addMember("Bilal", "member");
    await team.grant(asha, coding);
    await addTask(team, coding, { assigneeId: asha });
    await team.grant(bilal, electronics);

    let roots = await treeFor(team.adminId);
    expect(find(roots, coding).onePersonOnly).toBe(true);
    expect(find(roots, electronics).onePersonOnly).toBe(true);
    expect(find(roots, labs).onePersonOnly).toBe(false);

    // A lead in charge of the branch above counts as a second person.
    await team.own(team.memberId, labs);
    roots = await treeFor(team.adminId);
    expect(find(roots, coding).onePersonOnly).toBe(false);
    // Nobody at all isn't "one person".
    const empty = await team.addProject("Empty", root);
    roots = await treeFor(team.adminId);
    expect(find(roots, empty).onePersonOnly).toBe(false);
  });

  it("leaves someone who has finished, or a guest, out of who's on a branch", async () => {
    const { team, coding } = await makeTree();
    const asha = await team.addMember("Asha", "member");
    const gone = await team.addMember("Gone", "member");
    const guest = await team.addMember("Guest", "guest");
    await team.grant(asha, coding);
    await team.grant(gone, coding);
    await team.grant(guest, coding);
    await db().update(members).set({ status: "ended" }).where(eq(members.id, gone));
    expect(find(await treeFor(team.adminId), coding).onePersonOnly).toBe(true);
  });

  it("never mixes in another team's tasks, check-ins or people", async () => {
    const a = await makeTree();
    const b = await makeTree();
    const today = zonedDay(Date.now(), TZ);
    await addTask(b.team, b.coding, { dueAt: Date.now() - 5 * DAY, status: "submitted" });
    await addCheckin(b.team, b.team.internId, b.coding, today, { isBlocked: true });
    const roots = await treeFor(a.team.adminId);
    expect(find(roots, a.coding)).toMatchObject({
      health: { level: "grey" },
      toReview: 0,
      nextDueAt: null,
    });
  });
});
