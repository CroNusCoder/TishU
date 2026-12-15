import type { RiskAdviceResponse, RiskResponse } from "@tishu/shared";
import { ulid } from "ulid";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveRiskAdvice } from "../src/ai/risk-advice";
import { tasks } from "../src/db/schema";
import { aiTeam, answer, mockApi } from "./ai-helpers";
import { as, db, errorBody } from "./helpers";

// Step 4.07: the optional AI sentence on the risk radar. It never changes the list or the scores, only adds a line.

afterEach(() => vi.restoreAllMocks());

const DAY = 86_400_000;
type Team = Awaited<ReturnType<typeof aiTeam>>;

async function lateTask(team: Team, title: string, daysLate: number, projectId = team.projectA) {
  const now = Date.now();
  const id = ulid();
  await db()
    .insert(tasks)
    .values({
      id,
      teamId: team.teamId,
      projectId,
      title,
      createdBy: team.adminId,
      assigneeId: team.internId,
      status: "doing",
      dueAt: now - daysLate * DAY,
      createdAt: now - (daysLate + 5) * DAY,
      updatedAt: now,
    });
  return id;
}

const advise = (who: string, taskIds: string[]) =>
  as(who, "/api/ai/risk-advice", { body: { taskIds } });

describe("POST /api/ai/risk-advice", () => {
  it("sends only the titles and the reasons, and returns one sentence per task", async () => {
    const team = await aiTeam("Advice basics");
    const a = await lateTask(team, "Landing page copy", 3);
    const b = await lateTask(team, "Investor deck", 1.5);
    const { sent } = mockApi(
      answer({
        advice: [
          { task: "t1", sentence: "Ask Intern what is left and cut the second section." },
          { task: "t2", sentence: "Move the deadline to Friday with the reviewer." },
        ],
      }),
    );
    const res = await advise(team.adminId, [a, b]);
    expect(res.status).toBe(200);
    expect(((await res.json()) as RiskAdviceResponse).advice).toEqual([
      { taskId: a, sentence: "Ask Intern what is left and cut the second section." },
      { taskId: b, sentence: "Move the deadline to Friday with the reviewer." },
    ]);
    const body = JSON.stringify(sent[0]?.body);
    expect(body).toContain("Landing page copy");
    expect(body).toContain("3 days past its deadline.");
    // Nobody's name or id goes to the model.
    expect(body).not.toContain("Intern");
    expect(body).not.toContain(a);
  });

  it("only advises on tasks the radar shows this person; anything else is dropped before the call", async () => {
    const team = await aiTeam("Advice scope");
    const fine = ulid();
    await db()
      .insert(tasks)
      .values({
        id: fine,
        teamId: team.teamId,
        projectId: team.projectA,
        title: "Healthy",
        createdBy: team.adminId,
        status: "doing",
        dueAt: Date.now() + 5 * DAY,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    const { sent } = mockApi();
    const res = await advise(team.adminId, [fine, ulid()]);
    expect(((await res.json()) as RiskAdviceResponse).advice).toEqual([]);
    expect(sent).toHaveLength(0);

    // A lead with no branch sees nothing on the radar, so gets nothing back.
    const late = await lateTask(team, "Late", 2);
    expect(
      ((await (await advise(team.memberId, [late])).json()) as RiskAdviceResponse).advice,
    ).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("is refused while AI is off, and the radar itself still works", async () => {
    const team = await aiTeam("Advice off", false);
    const late = await lateTask(team, "Late anyway", 2);
    const { sent } = mockApi();
    const res = await advise(team.adminId, [late]);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject(errorBody("ai_unavailable"));
    expect(sent).toHaveLength(0);
    const radar = (await (await as(team.adminId, "/api/risk")).json()) as RiskResponse;
    expect(radar.tasks.map((t) => t.title)).toEqual(["Late anyway"]);
  });

  it("gives the same list and scores with AI on and off", async () => {
    const on = await aiTeam("Advice same on", true);
    const off = await aiTeam("Advice same off", false);
    for (const team of [on, off]) {
      await lateTask(team, "One", 1.5);
      await lateTask(team, "Two", 4);
    }
    const read = async (team: Team) =>
      ((await (await as(team.adminId, "/api/risk")).json()) as RiskResponse).tasks.map((t) => [
        t.title,
        t.score,
        t.reasons,
      ]);
    expect(await read(on)).toEqual(await read(off));
  });

  it("refuses guests and an empty or oversized list", async () => {
    const team = await aiTeam("Advice input");
    const guestId = await team.addMember("Guest", "guest");
    expect((await advise(guestId, [ulid()])).status).toBe(404);
    expect((await advise(team.adminId, [])).status).toBe(400);
    expect(
      (
        await advise(
          team.adminId,
          Array.from({ length: 11 }, () => ulid()),
        )
      ).status,
    ).toBe(400);
  });
});

describe("resolveRiskAdvice", () => {
  const shown = [
    {
      id: "A",
      key: "TSK-1",
      title: "One",
      status: "doing" as const,
      dueAt: 0,
      projectId: "p",
      projectName: "P",
      assigneeId: null,
      assigneeName: null,
      score: 50,
      reasons: [],
    },
    {
      id: "B",
      key: "TSK-2",
      title: "Two",
      status: "todo" as const,
      dueAt: 0,
      projectId: "p",
      projectName: "P",
      assigneeId: null,
      assigneeName: null,
      score: 40,
      reasons: [],
    },
  ];
  it("keeps one sentence per known task and drops the rest", () => {
    expect(
      resolveRiskAdvice(
        {
          advice: [
            { task: "t1", sentence: "  Check in   with the designer. " },
            { task: "t1", sentence: "A second one for the same task." },
            { task: "t3", sentence: "No such task." },
            { task: "B", sentence: "Not an id it was given." },
            { task: "t2", sentence: "" },
          ],
        },
        shown,
      ),
    ).toEqual([{ taskId: "A", sentence: "Check in with the designer." }]);
  });
  it("drops a sentence that asks for a secret, or runs far too long", () => {
    expect(
      resolveRiskAdvice(
        {
          advice: [
            { task: "t1", sentence: "Send the client the admin password so they can test." },
            { task: "t2", sentence: "word ".repeat(80) },
          ],
        },
        shown,
      ),
    ).toEqual([]);
  });
});
