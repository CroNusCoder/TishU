import {
  addMonths,
  allNumbersInFacts,
  type DraftMonthlyUpdateResponse,
  type ReviewSummaryResponse,
  zonedDay,
  zonedDaySpan,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tasks, teamUpdates, weeklyReviews } from "../src/db/schema";
import { aiTeam, answer, mockApi } from "./ai-helpers";
import { as, db, errorBody } from "./helpers";

// Step 4.08: drafted updates, with recorded answers. Every number in a draft must be in the facts, and a draft is
// only ever handed back to its owner to edit: nothing here saves, publishes or sends.

afterEach(() => vi.restoreAllMocks());

const TZ = "Asia/Kolkata";
const thisMonth = () => zonedDay(Date.now(), TZ).slice(0, 7);
const lastMonth = () => addMonths(thisMonth(), -1);
const at = (month: string, day: number) =>
  zonedDaySpan(`${month}-${String(day).padStart(2, "0")}`, TZ).start + 12 * 3_600_000;

type Team = Awaited<ReturnType<typeof aiTeam>>;

async function approved(team: Team, title: string, month: string, day: number) {
  const now = Date.now();
  await db()
    .insert(tasks)
    .values({
      id: ulid(),
      teamId: team.teamId,
      projectId: team.projectA,
      title,
      createdBy: team.adminId,
      assigneeId: team.internId,
      status: "done",
      doneAt: at(month, day),
      acceptedFirstTime: true,
      createdAt: now - 60 * 86_400_000,
      updatedAt: now,
    });
}

const monthly = (who: string, body: unknown) => as(who, "/api/ai/monthly-update", { body });

describe("POST /api/ai/monthly-update", () => {
  it("drafts the outline from the facts, takes out invented numbers, and saves nothing", async () => {
    const team = await aiTeam("Monthly draft");
    const month = lastMonth();
    await approved(team, "Pricing page", month, 4);
    await approved(team, "Signup emails", month, 9);
    const { sent } = mockApi(
      answer({
        highlights:
          "We approved 2 tasks, all of them on the first hand-in. Revenue grew 30% over the month.",
        goals: "No goals were set for the quarter yet.",
        slipped: "Nothing slipped: 0 tasks missed their deadline.",
        next: "- Hire 3 more interns.\n- Keep shipping the pricing work.",
        asks: "",
      }),
    );
    const res = await monthly(team.adminId, { month, audience: "investor" });
    expect(res.status).toBe(200);
    const draft = (await res.json()) as DraftMonthlyUpdateResponse;
    expect(draft.sections.map((section) => section.key)).toEqual([
      "highlights",
      "goals",
      "slipped",
      "next",
      "asks",
    ]);
    const [highlights, , slipped, next] = draft.sections;
    expect(highlights?.text).toBe("We approved 2 tasks, all of them on the first hand-in.");
    expect(highlights?.dropped).toBe(1);
    expect(next?.text).toBe("- Keep shipping the pricing work.");
    expect(next?.dropped).toBe(1);
    expect(slipped?.text).toBe("Nothing slipped: 0 tasks missed their deadline.");
    // Each number left is in the facts, and says which.
    const approvedFact = draft.facts.find((fact) => fact.label.startsWith("Tasks approved"));
    expect(approvedFact?.value).toBe(2);
    expect(highlights?.numbers).toEqual([
      { text: "2", factIds: expect.arrayContaining([approvedFact?.id]) as string[] },
    ]);
    for (const section of draft.sections) {
      expect(allNumbersInFacts(section.text, draft.facts)).toBe(true);
    }
    // The model saw facts with titles, no names; and the audience.
    const body = JSON.stringify(sent[0]?.body);
    expect(body).toContain("Tasks approved in");
    expect(body).toContain("investors");
    expect(body).not.toContain("Intern");
    // A draft is not an update until the owner saves it.
    expect(
      await db().select().from(teamUpdates).where(eq(teamUpdates.teamId, team.teamId)),
    ).toEqual([]);
  });

  it("drops a section that asks for a secret", async () => {
    const team = await aiTeam("Monthly secrets");
    mockApi(
      answer({
        highlights: "A good month.",
        goals: "",
        slipped: "",
        next: "",
        asks: "Please reply with your bank password so we can set up payouts.",
      }),
    );
    const draft = (await (
      await monthly(team.adminId, { month: lastMonth(), audience: "mentor" })
    ).json()) as DraftMonthlyUpdateResponse;
    expect(draft.sections.find((section) => section.key === "asks")).toMatchObject({
      text: "",
      dropped: 1,
    });
  });

  it("is for owners and admins, works only while AI is on, and leaves the facts to the hand-written route", async () => {
    const team = await aiTeam("Monthly access");
    const { spy } = mockApi();
    for (const who of [team.memberId, team.internId]) {
      expect((await monthly(who, { month: lastMonth(), audience: "team" })).status).toBe(404);
    }
    expect(
      (await monthly(team.adminId, { month: addMonths(thisMonth(), 1), audience: "team" })).status,
    ).toBe(400);
    expect((await monthly(team.adminId, { month: lastMonth(), audience: "press" })).status).toBe(
      400,
    );
    expect(spy.mock.calls.filter(([url]) => String(url).includes("anthropic"))).toEqual([]);

    const off = await aiTeam("Monthly off", false);
    const res = await monthly(off.adminId, { month: lastMonth(), audience: "team" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject(errorBody("ai_unavailable"));
    expect((await as(off.adminId, `/api/updates/facts?month=${lastMonth()}`)).status).toBe(200);
  });
});

/** A draft weekly review with a few facts, as the Monday cron run would leave it. */
async function review(team: Team, publishedAt: number | null = null, weekStart = "2026-11-30") {
  const id = ulid();
  const now = Date.now();
  const blocked = await team.addMember("Private Person", "member");
  await db()
    .insert(weeklyReviews)
    .values({
      id,
      teamId: team.teamId,
      weekStart,
      compiledAt: now,
      publishedAt,
      publishedBy: publishedAt === null ? null : team.adminId,
      notesMd: "",
      facts: {
        version: 1,
        approved: [{ projectId: team.projectA, memberId: team.internId, count: 4, firstTime: 3 }],
        slipped: [
          {
            taskId: ulid(),
            number: 17,
            title: "Refund flow",
            projectId: team.projectA,
            assigneeId: team.internId,
            dueAt: now - 3 * 86_400_000,
          },
        ],
        slippedCut: false,
        red: [],
        blocked: [
          {
            memberId: blocked,
            projectId: team.projectA,
            fromDay: "2026-12-01",
            from: now - 4 * 86_400_000,
            until: null,
          },
        ],
        noCheckins: [blocked],
        goals: [
          {
            goalId: ulid(),
            title: "Ten paying teams",
            status: "on_track",
            percent: 40,
            previous: 30,
          },
        ],
      },
    });
  return id;
}

const summarise = (who: string, reviewId: string) =>
  as(who, "/api/ai/review-summary", { body: { reviewId } });

describe("POST /api/ai/review-summary", () => {
  it("writes three paragraphs from the review's facts, and leaves the review as it was", async () => {
    const team = await aiTeam("Summary draft");
    const id = await review(team);
    const { sent } = mockApi(
      answer({
        shipped:
          "We approved 4 tasks this week, 75% of them first time. That beats last month's 90%.",
        slipped: "TSK-17 Refund flow slipped and is still open.",
        next: "Ten paying teams moved from 30 to 40 per cent, so keep going.",
      }),
    );
    const res = await summarise(team.adminId, id);
    expect(res.status).toBe(200);
    const draft = (await res.json()) as ReviewSummaryResponse;
    expect(draft.sections.map((section) => [section.key, section.text, section.dropped])).toEqual([
      ["shipped", "We approved 4 tasks this week, 75% of them first time.", 1],
      ["slipped", "TSK-17 Refund flow slipped and is still open.", 0],
      ["next", "Ten paying teams moved from 30 to 40 per cent, so keep going.", 0],
    ]);
    for (const section of draft.sections) {
      expect(allNumbersInFacts(section.text, draft.facts)).toBe(true);
      expect(section.numbers.every((number) => number.factIds.length > 0)).toBe(true);
    }
    // Who was blocked or quiet stays on the review: the model gets counts.
    const body = JSON.stringify(sent[0]?.body);
    expect(body).not.toContain("Private Person");
    expect(body).not.toContain("Intern");
    expect(body).toContain("Times someone was blocked during the week = 1");
    // Drafting doesn't write the notes or publish.
    const [row] = await db().select().from(weeklyReviews).where(eq(weeklyReviews.id, id));
    expect(row).toMatchObject({ notesMd: "", publishedAt: null });
  });

  it("only for a draft, only for owners and admins, and only for their own team", async () => {
    const team = await aiTeam("Summary access");
    const draft = await review(team);
    const published = await review(team, Date.now(), "2026-11-23");
    const { spy } = mockApi();
    expect((await summarise(team.adminId, published)).status).toBe(409);
    expect((await summarise(team.memberId, draft)).status).toBe(404);
    expect((await summarise(team.internId, draft)).status).toBe(404);
    const other = await aiTeam("Summary elsewhere");
    expect((await summarise(other.adminId, draft)).status).toBe(404);
    expect(spy.mock.calls.filter(([url]) => String(url).includes("anthropic"))).toEqual([]);
  });
});
