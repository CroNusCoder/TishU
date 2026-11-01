import { istDateTime, type TodayResponse } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkins, teams } from "../src/db/schema";
import { as, call, db, makeTeam } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

afterEach(() => {
  vi.useRealTimers();
});

const clock = (now: number) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
};

const post = (who: string, body: Record<string, unknown>) => as(who, "/api/checkins", { body });

const today = async (who: string) => {
  const res = await as(who, "/api/checkins/today");
  expect(res.status).toBe(200);
  return (await res.json()) as TodayResponse;
};

const rowsFor = (memberId: string) =>
  db().select().from(checkins).where(eq(checkins.memberId, memberId));

const NEAR_MIDNIGHT = istDateTime("2026-06-10", "23:50");
const JUST_AFTER = istDateTime("2026-06-11", "00:10");

describe("one check-in per person per IST day", () => {
  it("23:50 and 00:10 IST are different days, though the same UTC date", async () => {
    expect(new Date(NEAR_MIDNIGHT).getUTCDate()).toBe(new Date(JUST_AFTER).getUTCDate());
    clock(NEAR_MIDNIGHT);
    const team = await makeTeam();
    const first = await post(team.internId, { projectId: team.projectA, done: "Late night" });
    expect(await first.json()).toEqual({ day: "2026-06-10" });

    clock(JUST_AFTER);
    const second = await post(team.internId, { projectId: team.projectA, done: "New day" });
    expect(await second.json()).toEqual({ day: "2026-06-11" });

    const rows = await rowsFor(team.internId);
    expect(rows.map((r) => [r.day, r.done]).sort()).toEqual([
      ["2026-06-10", "Late night"],
      ["2026-06-11", "New day"],
    ]);
  });

  it("can be edited until midnight IST, keeping when it was first posted", async () => {
    clock(istDateTime("2026-06-10", "16:00"));
    const team = await makeTeam();
    await post(team.internId, { projectId: team.projectA, done: "First" });

    clock(istDateTime("2026-06-10", "23:59"));
    await post(team.internId, { projectId: team.projectA, done: "Edited", next: "More" });

    const rows = await rowsFor(team.internId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ done: "Edited", next: "More" });
    expect(rows[0]?.createdAt).toBe(istDateTime("2026-06-10", "16:00"));

    // After midnight, yesterday's can't be touched: this makes today's.
    clock(istDateTime("2026-06-11", "00:00"));
    await post(team.internId, { projectId: team.projectA, done: "Today" });
    const all = await rowsFor(team.internId);
    expect(all.find((r) => r.day === "2026-06-10")?.done).toBe("Edited");
    expect(all.find((r) => r.day === "2026-06-11")?.done).toBe("Today");
  });

  it("the day comes from the server, whatever the client sends", async () => {
    clock(NEAR_MIDNIGHT);
    const team = await makeTeam();
    const res = await post(team.internId, {
      projectId: team.projectA,
      done: "x",
      day: "2020-01-01",
    });
    expect(await res.json()).toEqual({ day: "2026-06-10" });
  });

  it("blank fields are stored as nothing", async () => {
    const team = await makeTeam();
    await post(team.internId, { projectId: team.projectA, done: "x", blocked: "  ", next: "" });
    const [row] = await rowsFor(team.internId);
    expect(row).toMatchObject({ blocked: null, next: null });
  });

  it.each([
    ["no project", { done: "x" }],
    ["text that's too long", { projectId: "ID", done: "x".repeat(2001) }],
  ])("rejects %s", async (_name, body) => {
    const team = await makeTeam();
    const fixed = { ...body, ...("projectId" in body ? { projectId: team.projectA } : {}) };
    expect((await post(team.internId, fixed)).status).toBe(400);
  });

  it("marks the team as changed", async () => {
    clock(NEAR_MIDNIGHT);
    const team = await makeTeam();
    clock(NEAR_MIDNIGHT + 1000);
    await post(team.internId, { projectId: team.projectA, done: "x" });
    const [row] = await db().select().from(teams).where(eq(teams.id, team.teamId));
    expect(row?.changedAt).toBe(NEAR_MIDNIGHT + 1000);
  });
});

describe("today's feed", () => {
  async function setUp() {
    const team = await makeTeam();
    await team.grant(team.memberId, team.projectB);
    return team;
  }
  const namesIn = (body: TodayResponse) => body.feed.map((c) => c.memberName);

  it("counts who's posted, and lists who hasn't", async () => {
    const team = await setUp();
    let body = await today(team.adminId);
    expect(body).toMatchObject({ expected: 2, posted: 0, mine: null, feed: [] });
    expect(body.missing.map((m) => m.name)).toEqual(["Intern", "Member"]);

    await post(team.internId, { projectId: team.projectA, done: "Stuff" });
    body = await today(team.adminId);
    expect(body).toMatchObject({ expected: 2, posted: 1 });
    expect(body.missing.map((m) => m.name)).toEqual(["Member"]);
    expect(body.feed[0]).toMatchObject({
      memberName: "Intern",
      projectName: "Project A",
      done: "Stuff",
    });
  });

  it("an admin can post, and isn't counted or chased", async () => {
    const team = await setUp();
    await post(team.adminId, { projectId: team.projectA, done: "Admin things" });
    const body = await today(team.adminId);
    expect(body).toMatchObject({ expected: 2, posted: 0 });
    expect(body.mine?.done).toBe("Admin things");
    expect(namesIn(body)).toEqual(["Admin"]);
    expect(body.missing.map((m) => m.name)).not.toContain("Admin");
  });

  it("leaves out anyone revoked or who hasn't joined", async () => {
    const team = await setUp();
    await team.addMember("Revoked", "intern", "revoked");
    await team.addMember("Invited", "intern", "invited");
    const body = await today(team.adminId);
    expect(body.expected).toBe(2);
    expect(body.missing.map((m) => m.name)).toEqual(["Intern", "Member"]);
  });

  it("only shows words from projects you can see, though your own is always there", async () => {
    const team = await setUp();
    await post(team.memberId, { projectId: team.projectB, blocked: "Secret blocker" });
    await post(team.internId, { projectId: team.projectA, done: "Mine" });

    const intern = await today(team.internId);
    expect(namesIn(intern)).toEqual(["Intern"]);
    expect(JSON.stringify(intern)).not.toContain("Secret blocker");
    // The count is the team's, but it says nothing about what was written.
    expect(intern.posted).toBe(2);
    expect(intern.mine?.done).toBe("Mine");

    const member = await today(team.memberId);
    expect(namesIn(member)).toEqual(["Member"]);
    expect(member.mine?.blocked).toBe("Secret blocker");

    const admin = await today(team.adminId);
    expect(namesIn(admin).sort()).toEqual(["Intern", "Member"]);
  });

  it("access to a parent project covers check-ins on what's under it", async () => {
    const team = await setUp();
    const child = await team.addProject("Child", team.projectA);
    await team.grant(team.memberId, child);
    await post(team.memberId, { projectId: child, done: "Child work" });
    expect(namesIn(await today(team.internId))).toEqual(["Member"]);
  });

  it("yesterday's aren't there", async () => {
    clock(NEAR_MIDNIGHT);
    const team = await setUp();
    await post(team.internId, { projectId: team.projectA, done: "Old" });
    clock(JUST_AFTER);
    const body = await today(team.adminId);
    expect(body.day).toBe("2026-06-11");
    expect(body.feed).toEqual([]);
    expect(body.posted).toBe(0);
  });

  it("another team's aren't there", async () => {
    const team: Team = await setUp();
    const other = await makeTeam();
    await post(other.internId, { projectId: other.projectA, done: "Theirs" });
    const body = await today(team.adminId);
    expect(body.feed).toEqual([]);
    expect(JSON.stringify(body)).not.toContain("Theirs");
  });

  it("needs a session", async () => {
    expect((await call("/api/checkins/today")).status).toBe(401);
  });
});

describe("the blocked alert links to the check-in screen", () => {
  it("opens where they can read it", async () => {
    const team = await makeTeam();
    await post(team.internId, { projectId: team.projectA, blocked: "Stuck" });
    const res = await as(team.adminId, "/api/notifications");
    const { groups } = (await res.json()) as {
      groups: { items: { kind: string; link: string }[] }[];
    };
    expect(groups[0]?.items[0]).toMatchObject({ kind: "blocked", link: "/checkin" });
  });
});
