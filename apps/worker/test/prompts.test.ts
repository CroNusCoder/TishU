import type { PromptDetail, TaskDetail } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { ulid } from "ulid";
import { reviews, submissions, teams } from "../src/db/schema";
import { as, db, makeTeam } from "./helpers";

async function addPrompt(
  who: string,
  body = "Write {count} on {topic}",
  title = "P",
  tag = "Content",
) {
  const res = await as(who, "/api/prompts", { body: { title, body, tag } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

const detail = async (who: string, id: string) => {
  const res = await as(who, `/api/prompts/${id}`);
  expect(res.status).toBe(200);
  return (await res.json()) as PromptDetail;
};

const edit = (who: string, id: string, body: unknown) =>
  as(who, `/api/prompts/${id}`, { method: "PATCH", body });

const restore = (who: string, id: string, version: unknown) =>
  as(who, `/api/prompts/${id}/restore`, { body: { version } });

describe("the library", () => {
  it("lists the current version of everything, sorted by title, for everyone on the team", async () => {
    const team = await makeTeam();
    const b = await addPrompt(team.adminId, "Body B", "B prompt");
    await addPrompt(team.adminId, "Body A", "A prompt");
    await edit(team.adminId, b, { body: "Body B2" });

    const res = await as(team.internId, "/api/prompts");
    const { prompts } = (await res.json()) as { prompts: PromptDetail[] };
    expect(prompts.map((p) => [p.title, p.body, p.currentVersion])).toEqual([
      ["A prompt", "Body A", 1],
      ["B prompt", "Body B2", 2],
    ]);
    expect(prompts[0]?.authorName).toBe("Admin");
  });

  it("an intern can still read and fill in when they can't edit", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    await db().update(teams).set({ membersCanEditPrompts: false }).where(eq(teams.id, team.teamId));
    expect((await detail(team.internId, id)).title).toBe("P");
    const saved = await as(team.internId, `/api/prompts/${id}/answers`, {
      method: "PUT",
      body: { values: { count: "5" } },
    });
    expect(saved.status).toBe(200);
    expect((await restore(team.internId, id, 1)).status).toBe(403);
    expect((await as(team.internId, `/api/prompts/${id}/archive`, { body: {} })).status).toBe(403);
  });

  it("archiving removes it from the library", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    expect((await as(team.adminId, `/api/prompts/${id}/archive`, { body: {} })).status).toBe(200);
    const res = await as(team.adminId, "/api/prompts");
    expect(((await res.json()) as { prompts: unknown[] }).prompts).toEqual([]);
    expect((await as(team.adminId, `/api/prompts/${id}`)).status).toBe(404);
  });

  it.each([
    ["no title", { title: " ", body: "B" }],
    ["no body", { title: "T", body: "" }],
    ["a tag that's too long", { title: "T", body: "B", tag: "x".repeat(41) }],
  ])("rejects %s", async (_name, body) => {
    const team = await makeTeam();
    expect((await as(team.adminId, "/api/prompts", { body })).status).toBe(400);
  });
});

describe("versions", () => {
  it("each edit of the text makes a version with an optional note", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId, "One");
    const first = await edit(team.memberId, id, { body: "Two", note: "Better" });
    expect(await first.json()).toEqual({ version: 2 });
    await edit(team.adminId, id, { body: "Three" });

    const prompt = await detail(team.adminId, id);
    expect(prompt.currentVersion).toBe(3);
    expect(prompt.body).toBe("Three");
    expect(prompt.versions.map((v) => [v.version, v.body, v.note, v.authorName])).toEqual([
      [3, "Three", null, "Admin"],
      [2, "Two", "Better", "Member"],
      [1, "One", null, "Admin"],
    ]);
  });

  it("the same text, or only a new title or tag, makes no version", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId, "One");
    expect(await (await edit(team.adminId, id, { body: "One", note: "Nope" })).json()).toEqual({
      version: 1,
    });
    await edit(team.adminId, id, { title: "New title", tag: null });
    const prompt = await detail(team.adminId, id);
    expect(prompt).toMatchObject({ title: "New title", tag: null, currentVersion: 1 });
    expect(prompt.versions).toHaveLength(1);
  });

  it("rejects an empty edit", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    expect((await edit(team.adminId, id, {})).status).toBe(400);
    expect((await edit(team.adminId, id, { note: "Only a note" })).status).toBe(400);
  });

  it("restore copies an old version into a new one and keeps the history", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId, "One");
    await edit(team.adminId, id, { body: "Two" });

    const res = await restore(team.memberId, id, 1);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: 3 });

    const prompt = await detail(team.adminId, id);
    expect(prompt.body).toBe("One");
    expect(prompt.versions.map((v) => [v.version, v.body, v.note])).toEqual([
      [3, "One", "Restored v1"],
      [2, "Two", null],
      [1, "One", null],
    ]);

    // Editing after a restore keeps counting up, with no clash.
    expect(await (await edit(team.adminId, id, { body: "Four" })).json()).toEqual({ version: 4 });
  });

  it("restore refuses the current version, a missing one and bad input", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    expect((await restore(team.adminId, id, 1)).status).toBe(400);
    expect((await restore(team.adminId, id, 9)).status).toBe(404);
    expect((await restore(team.adminId, id, "one")).status).toBe(400);
    expect((await restore(team.adminId, id, 0)).status).toBe(400);
  });
});

describe("remembered answers", () => {
  const save = (who: string, id: string, values: unknown) =>
    as(who, `/api/prompts/${id}/answers`, { method: "PUT", body: { values } });

  it("belong to one person, can be replaced, and can be forgotten", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    expect((await save(team.internId, id, { count: "5" })).status).toBe(200);
    expect((await detail(team.internId, id)).answers).toEqual({ count: "5" });
    expect((await detail(team.adminId, id)).answers).toBeNull();

    await save(team.internId, id, { count: "6", topic: "Loops" });
    expect((await detail(team.internId, id)).answers).toEqual({ count: "6", topic: "Loops" });

    const res = await as(team.internId, `/api/prompts/${id}/answers`, {
      method: "DELETE",
      body: {},
    });
    expect(res.status).toBe(200);
    expect((await detail(team.internId, id)).answers).toBeNull();
  });

  it("rejects too many or too long", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    const many = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, "v"]));
    expect((await save(team.adminId, id, many)).status).toBe(400);
    expect((await save(team.adminId, id, { a: "x".repeat(5001) })).status).toBe(400);
    expect((await save(team.adminId, id, { a: 1 })).status).toBe(400);
  });
});

describe("the team setting for who may edit prompts", () => {
  const setEditing = (team: Awaited<ReturnType<typeof makeTeam>>, on: boolean) =>
    db().update(teams).set({ membersCanEditPrompts: on }).where(eq(teams.id, team.teamId));

  it("off: members can read, fill in and remember answers, but not add, edit, restore or archive", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    await edit(team.adminId, id, { body: "Two {topic}" });
    await setEditing(team, false);

    const blocked: [string, string, unknown][] = [
      ["POST", "/api/prompts", { title: "Mine", body: "B" }],
      ["PATCH", `/api/prompts/${id}`, { body: "Three" }],
      ["POST", `/api/prompts/${id}/restore`, { version: 1 }],
      ["POST", `/api/prompts/${id}/archive`, {}],
    ];
    for (const [method, path, body] of blocked) {
      const res = await as(team.internId, path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect((await detail(team.internId, id)).currentVersion).toBe(2);
    const saved = await as(team.internId, `/api/prompts/${id}/answers`, {
      method: "PUT",
      body: { values: { topic: "Cells" } },
    });
    expect(saved.status).toBe(200);
    // Owners and admins can always edit.
    expect((await edit(team.adminId, id, { body: "Three" })).status).toBe(200);
  });

  it("on: members can add and edit again", async () => {
    const team = await makeTeam();
    await setEditing(team, false);
    await setEditing(team, true);
    const id = await addPrompt(team.internId);
    expect((await edit(team.internId, id, { body: "Mine, v2" })).status).toBe(200);
  });
});

describe("other teams", () => {
  it("can't read or change any of it", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const id = await addPrompt(other.adminId);
    const paths: [string, string, unknown][] = [
      ["GET", `/api/prompts/${id}`, undefined],
      ["PATCH", `/api/prompts/${id}`, { body: "x" }],
      ["POST", `/api/prompts/${id}/restore`, { version: 1 }],
      ["POST", `/api/prompts/${id}/archive`, {}],
      ["PUT", `/api/prompts/${id}/answers`, { values: {} }],
      ["DELETE", `/api/prompts/${id}/answers`, {}],
    ];
    for (const [method, path, body] of paths) {
      const res = await as(team.adminId, path, { method, body });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    const list = await as(team.adminId, "/api/prompts");
    expect(((await list.json()) as { prompts: unknown[] }).prompts).toEqual([]);
  });
});

describe("tasks and prompts", () => {
  it("a task keeps the version it was assigned with, whatever happens to the prompt", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId, "One", "MCQ");
    const versionId = (await detail(team.adminId, id)).currentVersionId;
    const made = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "T", promptVersionId: versionId },
    });
    const taskId = ((await made.json()) as { id: string }).id;

    await edit(team.adminId, id, { body: "Two" });
    const res = await as(team.adminId, `/api/tasks/${taskId}`);
    const task = (await res.json()) as TaskDetail;
    expect(task).toMatchObject({
      promptId: id,
      promptTitle: "MCQ",
      promptVersionId: versionId,
      promptVersion: 1,
    });
  });

  it("counts only the tasks this member could open", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    const versionId = (await detail(team.adminId, id)).currentVersionId;
    const add = (projectId: string) =>
      as(team.adminId, "/api/tasks", {
        body: { projectId, title: "T", promptVersionId: versionId },
      });
    await add(team.projectA);
    await add(team.projectB);
    expect((await detail(team.adminId, id)).usedInTasks).toBe(2);
    expect((await detail(team.internId, id)).usedInTasks).toBe(1);
  });
});

describe("results per version (step 2.05)", () => {
  type Outcome = ("approved" | "changes_requested" | null)[];
  type Team = Awaited<ReturnType<typeof makeTeam>>;

  /**
   * One task on the given version, with a submission per entry: each entry is that round's review, or null for a
   * submission not yet reviewed.
   */
  async function seedTask(
    team: Team,
    versionId: string,
    outcome: Outcome,
    projectId = team.projectA,
  ) {
    const res = await as(team.adminId, "/api/tasks", {
      body: {
        projectId,
        title: "T",
        // The intern was only given Project A.
        assigneeId: projectId === team.projectA ? team.internId : team.adminId,
        promptVersionId: versionId,
      },
    });
    expect(res.status).toBe(201);
    const { id: taskId } = (await res.json()) as { id: string };
    for (const [index, decision] of outcome.entries()) {
      const submissionId = ulid();
      await db()
        .insert(submissions)
        .values({
          id: submissionId,
          teamId: team.teamId,
          taskId,
          memberId: team.internId,
          links: [],
          round: index + 1,
          createdAt: Date.now() + index,
        });
      if (decision) {
        await db()
          .insert(reviews)
          .values({
            id: ulid(),
            teamId: team.teamId,
            submissionId,
            reviewerId: team.adminId,
            decision,
            createdAt: Date.now() + index,
          });
      }
    }
    return taskId;
  }

  const versionIds = async (who: string, id: string) =>
    Object.fromEntries((await detail(who, id)).versions.map((v) => [v.version, v.id]));
  const resultsOf = async (who: string, id: string) =>
    Object.fromEntries((await detail(who, id)).versions.map((v) => [v.version, v.results]));

  const APPROVED = "approved" as const;
  const CHANGES = "changes_requested" as const;

  it("counts used, approved, first-time and the median rounds for each version", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    await edit(team.adminId, id, { body: "Version two" });
    const v = await versionIds(team.adminId, id);

    // v1: five tasks. Approved at rounds 1, 1, 2 and 3; one still waiting after changes were asked for.
    for (const outcome of [
      [APPROVED],
      [APPROVED],
      [CHANGES, APPROVED],
      [CHANGES, CHANGES, APPROVED],
      [CHANGES, null],
    ] satisfies Outcome[]) {
      await seedTask(team, v[1] ?? "", outcome);
    }
    // v2: two tasks, one approved at round 2, one never handed in.
    await seedTask(team, v[2] ?? "", [CHANGES, APPROVED]);
    await seedTask(team, v[2] ?? "", []);

    const results = await resultsOf(team.adminId, id);
    expect(results[1]).toEqual({
      used: 5,
      approved: 4,
      firstTime: 2,
      medianRounds: 1.5,
      tooFew: false,
    });
    expect(results[2]).toEqual({
      used: 2,
      approved: 1,
      firstTime: 0,
      medianRounds: 2,
      tooFew: true,
    });
  });

  it("a version nobody used has zeros, no median, and is too few to judge", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    expect((await resultsOf(team.adminId, id))[1]).toEqual({
      used: 0,
      approved: 0,
      firstTime: 0,
      medianRounds: null,
      tooFew: true,
    });
    expect((await detail(team.adminId, id)).firstTimeRate).toBeNull();
  });

  it("the median of an odd count is the middle one", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    const v = await versionIds(team.adminId, id);
    for (const outcome of [
      [APPROVED],
      [CHANGES, APPROVED],
      [CHANGES, CHANGES, CHANGES, APPROVED],
    ]) {
      await seedTask(team, v[1] ?? "", outcome as Outcome);
    }
    expect((await resultsOf(team.adminId, id))[1]?.medianRounds).toBe(2);
  });

  it("archived tasks and tasks the member can't open don't count", async () => {
    const team = await makeTeam();
    const id = await addPrompt(team.adminId);
    const v = await versionIds(team.adminId, id);
    await seedTask(team, v[1] ?? "", [APPROVED]);
    await seedTask(team, v[1] ?? "", [APPROVED], team.projectB);
    const archived = await seedTask(team, v[1] ?? "", [APPROVED]);
    await as(team.adminId, `/api/tasks/${archived}/archive`, { body: {} });

    expect((await resultsOf(team.adminId, id))[1]?.used).toBe(2);
    // The intern was only given Project A.
    expect((await resultsOf(team.internId, id))[1]?.used).toBe(1);
  });

  it("the library carries the current version's first-time rate, once there are enough tasks", async () => {
    const team = await makeTeam();
    const strong = await addPrompt(team.adminId, "Strong", "A strong one");
    const weak = await addPrompt(team.adminId, "Weak", "B weak one");
    const fresh = await addPrompt(team.adminId, "Fresh", "C fresh one");
    const sv = await versionIds(team.adminId, strong);
    const wv = await versionIds(team.adminId, weak);
    for (let i = 0; i < 5; i += 1) {
      await seedTask(team, sv[1] ?? "", i < 4 ? [APPROVED] : [CHANGES, APPROVED]);
      await seedTask(team, wv[1] ?? "", i < 1 ? [APPROVED] : [CHANGES]);
    }
    const fv = await versionIds(team.adminId, fresh);
    await seedTask(team, fv[1] ?? "", [APPROVED]);

    const res = await as(team.adminId, "/api/prompts");
    const { prompts: rows } = (await res.json()) as {
      prompts: { title: string; firstTimeRate: number | null }[];
    };
    expect(rows.map((row) => [row.title, row.firstTimeRate])).toEqual([
      ["A strong one", 0.8],
      ["B weak one", 0.2],
      ["C fresh one", null],
    ]);

    // A new version starts again: the old version's numbers don't carry over.
    await edit(team.adminId, strong, { body: "Strong, rewritten" });
    const again = (await (await as(team.adminId, "/api/prompts")).json()) as {
      prompts: { title: string; firstTimeRate: number | null }[];
    };
    expect(again.prompts[0]?.firstTimeRate).toBeNull();
  });
});
