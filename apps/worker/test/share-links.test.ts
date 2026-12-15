import {
  type CreateShareLinkResponse,
  SHARE_PASSCODE_HEADER,
  SHARE_PASSCODE_MAX_TRIES,
  type ShareLinksResponse,
  type SharedBranchResponse,
} from "@tishu/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { monotonicFactory } from "ulid";
import { describe, expect, it } from "vitest";
import {
  attachments,
  checkins,
  comments,
  guides,
  members,
  prompts,
  shareLinks,
  tasks,
  teams,
} from "../src/db/schema";
import app from "../src/index";
import { as, call, db, makeTeam } from "./helpers";

// Step 5.10: share links and guests.

const ulid = monotonicFactory();
const DAY = 24 * 60 * 60 * 1000;
type Team = Awaited<ReturnType<typeof makeTeam>>;

const SECRETS = {
  comment: "COMMENT-SECRET-7f3",
  checkin: "CHECKIN-SECRET-2a9",
  guide: "GUIDE-SECRET-5c1",
  file: "FILE-SECRET-8d4.pdf",
  prompt: "PROMPT-SECRET-1b6",
  email: "lead-secret@example.com",
  description: "DESCRIPTION-SECRET-4e2",
  other: "OTHER-BRANCH-SECRET-9f0",
};

let number = 1;
async function addTask(
  team: Team,
  projectId: string,
  title: string,
  fields: Partial<typeof tasks.$inferInsert> = {},
) {
  const id = ulid();
  const now = Date.now();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      projectId,
      title,
      createdBy: team.adminId,
      number: number++,
      createdAt: now,
      updatedAt: now,
      ...fields,
    } as typeof tasks.$inferInsert);
  return id;
}

/** A branch, Project A with Design under it, holding everything a share link must never show. */
async function setUp() {
  const team = await makeTeam("Share Co");
  const lead = await team.addMember("Lena Lead", "lead", "active", null, SECRETS.email);
  await team.own(lead, team.projectA);
  const design = await team.addProject("Design", team.projectA);
  const first = await addTask(team, team.projectA, "Ship the landing page", {
    assigneeId: team.internId,
    details: SECRETS.description,
    dueAt: Date.now() + 3 * DAY,
  });
  await addTask(team, design, "Pick the colours", { assigneeId: lead });
  await addTask(team, design, "Old finished work", {
    status: "done",
    doneAt: Date.now() - 60 * DAY,
  });
  await addTask(team, team.projectA, "Finished this week", {
    status: "done",
    doneAt: Date.now() - DAY,
  });
  await addTask(team, team.projectA, "Archived task", { archivedAt: Date.now() });
  await addTask(team, team.projectB, SECRETS.other);
  const now = Date.now();
  await db().insert(comments).values({
    id: ulid(),
    teamId: team.teamId,
    taskId: first,
    authorId: team.adminId,
    body: SECRETS.comment,
    createdAt: now,
  });
  await db().insert(checkins).values({
    id: ulid(),
    teamId: team.teamId,
    memberId: team.internId,
    projectId: team.projectA,
    day: "2026-12-14",
    done: SECRETS.checkin,
    blocked: null,
    isBlocked: false,
    createdAt: now,
  });
  await db()
    .insert(guides)
    .values({
      id: ulid(),
      teamId: team.teamId,
      projectId: team.projectA,
      title: SECRETS.guide,
      bodyMd: SECRETS.guide,
      updatedBy: team.adminId,
      createdAt: now,
      updatedAt: now,
    } as typeof guides.$inferInsert);
  await db()
    .insert(attachments)
    .values({
      id: ulid(),
      teamId: team.teamId,
      taskId: first,
      r2Key: `team/${team.teamId}/task/${first}/x`,
      filename: SECRETS.file,
      size: 10,
      type: "application/pdf",
      uploadedBy: team.adminId,
      createdAt: now,
    });
  await db()
    .insert(prompts)
    .values({
      id: ulid(),
      teamId: team.teamId,
      title: SECRETS.prompt,
      createdAt: now,
    } as typeof prompts.$inferInsert);
  return { team, lead, design };
}

async function createLink(memberId: string, body: Record<string, unknown>) {
  const res = await as(memberId, "/api/share-links", { body });
  expect(res.status).toBe(201);
  return (await res.json()) as CreateShareLinkResponse;
}

const view = (token: string, passcode?: string) =>
  call(
    `/api/public/share/${token}`,
    passcode === undefined ? {} : { headers: { [SHARE_PASSCODE_HEADER]: passcode } },
  );

const keys = (value: object) => Object.keys(value).sort();

describe("a share link's view", () => {
  it("holds only the allowed fields, checked one by one, and nothing the team wrote besides titles", async () => {
    const { team } = await setUp();
    const { token, link } = await createLink(team.adminId, { projectId: team.projectA });
    expect(link).toMatchObject({ hasPasscode: false, showNames: false, views: 0 });
    expect(link.expiresAt - link.createdAt).toBe(30 * DAY);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const res = await view(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("x-robots-tag")).toContain("noindex");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const text = await res.text();
    const body = JSON.parse(text) as SharedBranchResponse;

    expect(keys(body)).toEqual([
      "expiresAt",
      "moreTasks",
      "projects",
      "showNames",
      "tasks",
      "team",
    ]);
    expect(body.team).toBe("Share Co");
    expect(body.showNames).toBe(false);
    expect(body.moreTasks).toBe(0);
    for (const project of body.projects) {
      expect(keys(project)).toEqual([
        "done",
        "health",
        "key",
        "leadName",
        "name",
        "open",
        "parentKey",
        "status",
      ]);
      expect(project.leadName).toBeNull();
    }
    expect(body.projects.map((p) => [p.key, p.parentKey, p.name])).toEqual([
      [0, null, "Project A"],
      [1, 0, "Design"],
    ]);
    for (const task of body.tasks) {
      expect(keys(task)).toEqual(["assigneeName", "projectKey", "status", "title"]);
      expect(task.assigneeName).toBeNull();
    }
    // Open tasks first, then what was finished in the last 30 days. Not older work, archived tasks or other branches.
    expect(body.tasks.map((t) => [t.title, t.status, t.projectKey])).toEqual([
      ["Ship the landing page", "todo", 0],
      ["Pick the colours", "todo", 1],
      ["Finished this week", "done", 0],
    ]);

    for (const secret of Object.values(SECRETS)) expect(text).not.toContain(secret);
    expect(text).not.toContain("Project B");
    // No database ids leave: neither the team's, the projects', the tasks' nor the people's.
    expect(text).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/);
    expect(text).not.toContain("@");
  });

  it("shows names only when the link says so, and never an email address", async () => {
    const { team } = await setUp();
    const { token } = await createLink(team.adminId, { projectId: team.projectA, showNames: true });
    const res = await view(token);
    const text = await res.text();
    const body = JSON.parse(text) as SharedBranchResponse;
    expect(body.showNames).toBe(true);
    expect(body.projects[0]?.leadName).toBe("Lena Lead");
    expect(body.tasks.map((t) => t.assigneeName)).toEqual(["Intern", "Lena Lead", null]);
    expect(text).not.toContain(SECRETS.email);
    expect(text).not.toContain("@");
  });

  it("shares a project further down on its own, without the branch above it", async () => {
    const { team, design } = await setUp();
    const { token } = await createLink(team.adminId, { projectId: design });
    const body = (await (await view(token)).json()) as SharedBranchResponse;
    expect(body.projects.map((p) => [p.key, p.parentKey, p.name])).toEqual([[0, null, "Design"]]);
    expect(body.tasks.map((t) => t.title)).toEqual(["Pick the colours"]);
  });

  it("counts each view", async () => {
    const { team } = await setUp();
    const { token, link } = await createLink(team.adminId, { projectId: team.projectA });
    await view(token);
    await view(token);
    const list = (await (await as(team.adminId, "/api/share-links")).json()) as ShareLinksResponse;
    const found = list.links.find((l) => l.id === link.id);
    expect(found?.views).toBe(2);
    expect(found?.lastViewedAt).not.toBeNull();
  });

  it("answers 404 for a revoked, expired, malformed or unknown link, and when the team is closed", async () => {
    const { team } = await setUp();
    const revoked = await createLink(team.adminId, { projectId: team.projectA });
    expect((await view(revoked.token)).status).toBe(200);
    const res = await as(team.adminId, `/api/share-links/${revoked.link.id}/revoke`, {
      method: "POST",
      body: {},
    });
    expect(res.status).toBe(200);
    expect((await view(revoked.token)).status).toBe(404);

    const expired = await createLink(team.adminId, { projectId: team.projectA, expiresInDays: 1 });
    await db()
      .update(shareLinks)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(shareLinks.id, expired.link.id));
    expect((await view(expired.token)).status).toBe(404);

    expect((await view("not-a-token")).status).toBe(404);
    expect((await view("A".repeat(43))).status).toBe(404);

    const live = await createLink(team.adminId, { projectId: team.projectA });
    await db().update(teams).set({ suspendedAt: Date.now() }).where(eq(teams.id, team.teamId));
    expect((await view(live.token)).status).toBe(404);
    await db().update(teams).set({ suspendedAt: null }).where(eq(teams.id, team.teamId));
    expect((await view(live.token)).status).toBe(200);
  });
});

describe("a share link's passcode", () => {
  it("asks for it, refuses a wrong one with 404, and takes the right one", async () => {
    const { team } = await setUp();
    const { token, link } = await createLink(team.adminId, {
      projectId: team.projectA,
      passcode: "orange42",
    });
    expect(link.hasPasscode).toBe(true);
    const missing = await view(token);
    expect(missing.status).toBe(401);
    expect(await missing.json()).toMatchObject({ error: "passcode_required" });
    expect((await view(token, "lemon42")).status).toBe(404);
    expect((await view(token, "x")).status).toBe(404);
    expect((await view(token, "orange42")).status).toBe(200);
    const [row] = await db().select().from(shareLinks).where(eq(shareLinks.id, link.id));
    expect(row?.failedTries).toBe(0);
    expect(row?.passcodeHash).not.toContain("orange42");
  });

  it("locks the link after too many wrong tries, even for the right passcode, until the lock ends", async () => {
    const { team } = await setUp();
    const { token, link } = await createLink(team.adminId, {
      projectId: team.projectA,
      passcode: "orange42",
    });
    for (let i = 0; i < SHARE_PASSCODE_MAX_TRIES; i += 1) {
      expect((await view(token, `wrong${i}`)).status).toBe(404);
    }
    const locked = await view(token, "orange42");
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    await db()
      .update(shareLinks)
      .set({ lockedUntil: Date.now() - 1 })
      .where(eq(shareLinks.id, link.id));
    expect((await view(token, "orange42")).status).toBe(200);
  });

  it("Gate E: counts wrong tries sent at the same moment, one by one", async () => {
    const { team } = await setUp();
    const { token } = await createLink(team.adminId, {
      projectId: team.projectA,
      passcode: "orange42",
    });
    const guesses = Array.from({ length: SHARE_PASSCODE_MAX_TRIES * 2 }, (_, i) =>
      view(token, `wrong${i}`),
    );
    const answers = await Promise.all(guesses);
    // No more than the allowed number of guesses is ever checked; the rest are refused as locked.
    expect(answers.filter((r) => r.status === 404).length).toBeLessThanOrEqual(
      SHARE_PASSCODE_MAX_TRIES,
    );
    expect((await view(token, "orange42")).status).toBe(429);
  });

  it("Gate E: checks no passcode while the app is read-only, since it couldn't count the try", async () => {
    const { team } = await setUp();
    const { token, link } = await createLink(team.adminId, {
      projectId: team.projectA,
      passcode: "orange42",
    });
    const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined };
    const res = await app.fetch(
      new Request(`https://tishu.test/api/public/share/${token}`, {
        headers: { [SHARE_PASSCODE_HEADER]: "wrong1", "cf-connecting-ip": "203.0.113.9" },
      }),
      { ...env, READ_ONLY: "1" } as typeof env,
      ctx as unknown as ExecutionContext,
    );
    expect(res.status).toBe(503);
    const [row] = await db().select().from(shareLinks).where(eq(shareLinks.id, link.id));
    expect(row?.failedTries).toBe(0);
  });
});

describe("managing share links", () => {
  it("lets a lead share and revoke their own branch, and nothing else", async () => {
    const { team, lead } = await setUp();
    const mine = await createLink(lead, { projectId: team.projectA, label: "For the client" });
    expect(mine.link).toMatchObject({ label: "For the client", canRevoke: true });
    const elsewhere = await as(lead, "/api/share-links", { body: { projectId: team.projectB } });
    expect(elsewhere.status).toBe(404);

    const ownerLink = await createLink(team.adminId, { projectId: team.projectB });
    const leadList = (await (await as(lead, "/api/share-links")).json()) as ShareLinksResponse;
    expect(leadList.links.map((l) => l.id)).toEqual([mine.link.id]);
    const ownerList = (await (
      await as(team.adminId, "/api/share-links")
    ).json()) as ShareLinksResponse;
    expect(ownerList.links.map((l) => l.id).sort()).toEqual(
      [mine.link.id, ownerLink.link.id].sort(),
    );
    const byProject = (await (
      await as(team.adminId, `/api/share-links?projectId=${team.projectB}`)
    ).json()) as ShareLinksResponse;
    expect(byProject.links.map((l) => l.id)).toEqual([ownerLink.link.id]);

    const revokeOther = await as(lead, `/api/share-links/${ownerLink.link.id}/revoke`, {
      method: "POST",
      body: {},
    });
    expect(revokeOther.status).toBe(404);
    expect((await view(ownerLink.token)).status).toBe(200);
  });

  it("refuses members and guests, and never reaches another team's link", async () => {
    const { team } = await setUp();
    const guest = await team.addMember("Gita Guest", "guest");
    await team.grant(guest, team.projectA);
    for (const who of [team.internId, guest]) {
      const res = await as(who, "/api/share-links", { body: { projectId: team.projectA } });
      expect(res.status).toBe(404);
      const list = (await (await as(who, "/api/share-links")).json()) as ShareLinksResponse;
      expect(list.links).toEqual([]);
    }
    const { link, token } = await createLink(team.adminId, { projectId: team.projectA });
    const other = await makeTeam("Other Co");
    const res = await as(other.adminId, `/api/share-links/${link.id}/revoke`, {
      method: "POST",
      body: {},
    });
    expect(res.status).toBe(404);
    const otherCreate = await as(other.adminId, "/api/share-links", {
      body: { projectId: team.projectA },
    });
    expect(otherCreate.status).toBe(404);
    expect((await view(token)).status).toBe(200);
  });

  it("checks what it's given and records each change in the audit log", async () => {
    const { team } = await setUp();
    for (const body of [
      { projectId: team.projectA, expiresInDays: 0 },
      { projectId: team.projectA, expiresInDays: 366 },
      { projectId: team.projectA, passcode: "123" },
    ]) {
      const res = await as(team.adminId, "/api/share-links", { body });
      expect(res.status).toBe(400);
    }
    const { link } = await createLink(team.adminId, {
      projectId: team.projectA,
      expiresInDays: 7,
      passcode: "  9876  ",
    });
    expect(link.expiresAt - link.createdAt).toBe(7 * DAY);
    await as(team.adminId, `/api/share-links/${link.id}/revoke`, { method: "POST", body: {} });
    const log = await env.DB.prepare(
      "SELECT action, detail FROM audit_log WHERE team_id = ? AND target_id = ? ORDER BY id",
    )
      .bind(team.teamId, link.id)
      .all<{ action: string; detail: string }>();
    expect(log.results.map((r) => r.action)).toEqual(["share_link.created", "share_link.revoked"]);
    expect(log.results.map((r) => r.detail).join(" ")).not.toContain("9876");
  });
});

describe("guests", () => {
  it("read the branches they were given and nothing else, and change nothing", async () => {
    const { team } = await setUp();
    const guest = await team.addMember("Gita Guest", "guest");
    await team.grant(guest, team.projectA);
    const taskCalled = async (title: string) => {
      const [row] = await db()
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.teamId, team.teamId), eq(tasks.title, title)));
      return row;
    };
    const given = await taskCalled("Ship the landing page");
    const other = await taskCalled(SECRETS.other);
    expect((await as(guest, `/api/tasks/${given?.id}`)).status).toBe(200);
    expect((await as(guest, `/api/tasks/${other?.id}`)).status).toBe(404);
    const comment = await as(guest, `/api/tasks/${given?.id}/comments`, { body: { body: "Hi" } });
    expect([403, 404]).toContain(comment.status);
    const created = await as(guest, "/api/tasks", {
      body: { projectId: team.projectA, title: "Guest task" },
    });
    expect([403, 404]).toContain(created.status);
    const [me] = await db()
      .select({ role: members.role })
      .from(members)
      .where(eq(members.id, guest));
    expect(me?.role).toBe("guest");
  });
});

describe("the share page itself", () => {
  it("is kept out of search before the app runs", async () => {
    const res = await call(`/s/${"a".repeat(43)}`);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
