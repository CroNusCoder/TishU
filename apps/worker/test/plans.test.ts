import { env } from "cloudflare:workers";
import {
  addDays,
  limitsFor,
  memberResponseSchema,
  usageResponseSchema,
  zonedDay,
} from "@tishu/shared";
import { and, count, eq, inArray } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it } from "vitest";
import { aiBlockedReason } from "../src/ai/client";
import { aiConfig, teamBudgetMicros } from "../src/ai/config";
import { grantPlanStatements, parseGrantPlanArgs } from "../src/db/plan-grant";
import { checkSeatFree, limitsLifted } from "../src/lib/plans";
import { aiUsage, auditLog, mapSnapshots, members, teams } from "../src/db/schema";
import { callerFor } from "./ai-helpers";
import { as, db, errorBody, fetchWorker, makeTeam, signIn } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

const FREE = limitsFor("free");
const TEAM = limitsFor("team");

let counter = 0;
const email = () => `plan-${Date.now()}-${(counter += 1)}@example.com`;

/** A team on the free plan (makeTeam puts teams on the Team plan, as every team made before plans is). */
async function freeTeam(name: string) {
  const t = await makeTeam(name);
  await setPlan(t, "free", null);
  return t;
}

/** A team whose Team plan ended a moment ago: it reads as the free plan. */
async function expiredTeam(name: string) {
  const t = await makeTeam(name);
  await setPlan(t, "team", Date.now() - 1000);
  return t;
}

const setPlan = (t: Team, plan: string, planUntil: number | null) =>
  db().update(teams).set({ plan, planUntil }).where(eq(teams.id, t.teamId));

const add = (t: Team, role: string) =>
  as(t.adminId, "/api/members", { body: { name: "Someone", email: email(), role } });

async function seats(t: Team, guests: boolean) {
  const [row] = await db()
    .select({ n: count() })
    .from(members)
    .where(and(eq(members.teamId, t.teamId), inArray(members.status, ["active", "invited"])));
  const [guestRow] = await db()
    .select({ n: count() })
    .from(members)
    .where(
      and(
        eq(members.teamId, t.teamId),
        eq(members.role, "guest"),
        inArray(members.status, ["active", "invited"]),
      ),
    );
  const g = guestRow?.n ?? 0;
  return guests ? g : (row?.n ?? 0) - g;
}

/** Fills the team's seats of one kind up to `target`. makeTeam starts with three people and no guests. */
async function fillTo(t: Team, role: "member" | "guest", target: number) {
  while ((await seats(t, role === "guest")) < target) {
    const res = await add(t, role);
    expect(res.status, await res.clone().text()).toBe(201);
  }
}

beforeEach(async () => {
  await db().run("DELETE FROM join_attempts");
});

describe("members", () => {
  it("adds people below and up to the line, and refuses the one past it with a clear message", async () => {
    const t = await freeTeam("Plan seats");
    await fillTo(t, "member", FREE.members - 1);
    expect((await add(t, "member")).status).toBe(201); // the last seat
    expect(await seats(t, false)).toBe(FREE.members);

    const over = await add(t, "member");
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual(errorBody("plan_limit_members"));
    expect(await seats(t, false)).toBe(FREE.members);
  });

  it("counts guests apart from the team", async () => {
    const t = await freeTeam("Plan guests");
    await fillTo(t, "member", FREE.members);
    await fillTo(t, "guest", FREE.guests - 1);
    expect((await add(t, "guest")).status).toBe(201);
    const over = await add(t, "guest");
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual(errorBody("plan_limit_guests"));
  });

  it("frees a seat when someone is revoked, and takes one back on restore", async () => {
    const t = await freeTeam("Plan restore");
    await fillTo(t, "member", FREE.members);
    const revoke = await as(t.adminId, `/api/members/${t.internId}/revoke`, { body: {} });
    expect(revoke.status).toBe(200);
    expect((await add(t, "member")).status).toBe(201);
    const restore = await as(t.adminId, `/api/members/${t.internId}/restore`, { body: {} });
    expect(restore.status).toBe(409);
    expect(await restore.json()).toEqual(errorBody("plan_limit_members"));
  });

  it("stops a guest becoming a team member when the team is full, and leaves other edits alone", async () => {
    const t = await freeTeam("Plan role change");
    await fillTo(t, "member", FREE.members);
    const guest = memberResponseSchema.parse(await (await add(t, "guest")).json()).member;
    const edit = (body: Record<string, unknown>) =>
      as(t.adminId, `/api/members/${guest.id}`, { method: "PATCH", body });
    expect((await edit({ role: "member" })).status).toBe(409);
    expect((await edit({ name: "Renamed guest" })).status).toBe(200);
    // A full team member's own role change doesn't take a second seat.
    const lead = await as(t.adminId, `/api/members/${t.internId}`, {
      method: "PATCH",
      body: { role: "lead" },
    });
    expect(lead.status).toBe(200);
  });

  it("a team on the Team plan has room for more", async () => {
    const t = await makeTeam("Plan team seats");
    await fillTo(t, "member", FREE.members);
    expect((await add(t, "member")).status).toBe(201);
    expect(TEAM.members).toBeGreaterThan(FREE.members);
  });

  it("after a plan ends, keeps everyone but adds no one past the free plan", async () => {
    const t = await makeTeam("Plan ended seats");
    await fillTo(t, "member", FREE.members + 2);
    await setPlan(t, "team", Date.now() - 1000);
    const over = await add(t, "member");
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual(errorBody("plan_limit_members"));
    expect(await seats(t, false)).toBe(FREE.members + 2);
    // Everyone is still there and can still sign in and work.
    const res = await as(t.internId, "/api/team");
    expect(res.status).toBe(200);
  });
});

describe("the local switch", () => {
  it("lifts the limits only on a developer's machine with PLAN_LIMITS off", async () => {
    expect(limitsLifted({ ENVIRONMENT: "local", PLAN_LIMITS: "off" })).toBe(true);
    expect(limitsLifted({ ENVIRONMENT: "local", PLAN_LIMITS: "on" })).toBe(false);
    expect(limitsLifted({ ENVIRONMENT: "local" })).toBe(false);
    expect(limitsLifted({ ENVIRONMENT: "staging", PLAN_LIMITS: "off" })).toBe(false);
    expect(limitsLifted({ ENVIRONMENT: "production", PLAN_LIMITS: "off" })).toBe(false);

    const t = await freeTeam("Plan switch");
    await fillTo(t, "member", FREE.members);
    const [team] = await db().select().from(teams).where(eq(teams.id, t.teamId));
    if (!team) throw new Error("no team");
    const now = Date.now();
    await expect(
      checkSeatFree({ ENVIRONMENT: "local", PLAN_LIMITS: "off" }, db(), team, "member", now),
    ).resolves.toBeUndefined();
    await expect(
      checkSeatFree({ ENVIRONMENT: "production", PLAN_LIMITS: "off" }, db(), team, "member", now),
    ).rejects.toThrow();
  });
});

describe("storage", () => {
  const tokens = new Map<string, string>();
  const tokenFor = async (id: string) => {
    let token = tokens.get(id);
    if (!token) {
      token = (await signIn(id)).token;
      tokens.set(id, token);
    }
    return token;
  };
  const upload = async (t: Team, taskId: string, size: number) =>
    fetchWorker(`https://tishu.test/api/tasks/${taskId}/files`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await tokenFor(t.adminId)}`,
        "content-type": "text/plain",
        "x-filename": "notes.txt",
      },
      body: "x".repeat(size),
    });
  const addTask = async (t: Team) => {
    const res = await as(t.adminId, "/api/tasks", { body: { projectId: t.projectA, title: "T" } });
    return ((await res.json()) as { id: string }).id;
  };
  const setUsed = (t: Team, bytes: number) =>
    db().update(teams).set({ storageBytes: bytes }).where(eq(teams.id, t.teamId));
  const used = async (t: Team) =>
    (await db().select({ b: teams.storageBytes }).from(teams).where(eq(teams.id, t.teamId)))[0]?.b;

  it("takes a file below and exactly up to the line, and refuses one past it", async () => {
    const t = await freeTeam("Plan storage");
    const taskId = await addTask(t);
    await setUsed(t, FREE.storageBytes - 20);
    expect((await upload(t, taskId, 10)).status).toBe(201); // below
    expect((await upload(t, taskId, 10)).status).toBe(201); // exactly at the line
    expect(await used(t)).toBe(FREE.storageBytes);
    const over = await upload(t, taskId, 1);
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual(errorBody("plan_limit_storage"));
    expect(await used(t)).toBe(FREE.storageBytes);
  });

  it("refuses new files after a plan ends, and keeps the old ones", async () => {
    const t = await makeTeam("Plan storage ended");
    const taskId = await addTask(t);
    expect((await upload(t, taskId, 5)).status).toBe(201);
    await setUsed(t, FREE.storageBytes + 1);
    expect((await upload(t, taskId, 5)).status).toBe(201); // still on the Team plan
    await setPlan(t, "team", Date.now() - 1000);
    expect((await upload(t, taskId, 5)).status).toBe(409);
    const detail = (await (await as(t.adminId, `/api/tasks/${taskId}`)).json()) as {
      files: unknown[];
    };
    expect(detail.files).toHaveLength(2);
  });
});

describe("AI budget", () => {
  const config = () => {
    const c = aiConfig(env);
    if (!c) throw new Error("AI is set up in tests");
    return c;
  };
  const spend = (t: Team, micros: number) =>
    db().insert(aiUsage).values({
      id: ulid(),
      teamId: t.teamId,
      memberId: t.adminId,
      feature: "explain",
      model: "claude-haiku-5-5",
      estimatedCost: micros,
      outcome: "ok",
      at: Date.now(),
    });
  const on = (t: Team) => db().update(teams).set({ aiEnabled: true }).where(eq(teams.id, t.teamId));
  const blocked = async (t: Team) =>
    aiBlockedReason(db(), config(), await callerFor(t.teamId, t.internId), null, Date.now());

  it("caps the budget at the plan, below the deployment's default", () => {
    expect(teamBudgetMicros({ teamMonthlyBudgetMicros: 5_000_000 }, null, 1_000_000)).toBe(
      1_000_000,
    );
    expect(teamBudgetMicros({ teamMonthlyBudgetMicros: 5_000_000 }, 500_000, 1_000_000)).toBe(
      500_000,
    );
    expect(teamBudgetMicros({ teamMonthlyBudgetMicros: 5_000_000 }, null, 15_000_000)).toBe(
      5_000_000,
    );
  });

  it("allows AI below the free plan's cap and stops it at and past the line", async () => {
    const t = await freeTeam("Plan AI");
    await on(t);
    await spend(t, FREE.aiMonthlyMicros - 1);
    expect(await blocked(t)).toBeNull();
    await spend(t, 1);
    expect(await blocked(t)).toBe("budget");
    await spend(t, 1);
    expect(await blocked(t)).toBe("budget");
  });

  it("uses the deployment's default on the Team plan, and the free cap once that plan has ended", async () => {
    const t = await makeTeam("Plan AI team");
    await on(t);
    await spend(t, FREE.aiMonthlyMicros);
    expect(await blocked(t)).toBeNull();
    await setPlan(t, "team", Date.now() - 1000);
    expect(await blocked(t)).toBe("budget");
  });

  it("refuses an owner's budget above the plan, and shows the plan's cap as the most", async () => {
    const t = await freeTeam("Plan AI budget");
    const write = (body: unknown) =>
      as(t.adminId, "/api/ai", {
        method: "PATCH",
        body,
        headers: { origin: "https://tishu.test" },
      });
    const over = await write({ monthlyBudgetUsd: FREE.aiMonthlyMicros / 1_000_000 + 1 });
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual(errorBody("plan_limit_ai"));
    expect((await write({ monthlyBudgetUsd: FREE.aiMonthlyMicros / 1_000_000 })).status).toBe(200);
    const overview = (await (await as(t.adminId, "/api/ai")).json()) as Record<string, unknown>;
    expect(overview.maxBudgetMicros).toBe(FREE.aiMonthlyMicros);
    expect(overview.effectiveBudgetMicros).toBe(FREE.aiMonthlyMicros);
  });
});

describe("map history", () => {
  const history = (t: Team, day: string) => as(t.adminId, `/api/projects/history?day=${day}`);
  const today = (t: { timezone?: string }) => zonedDay(Date.now(), t.timezone ?? "Asia/Kolkata");
  const snapshot = (t: Team, day: string) =>
    db()
      .insert(mapSnapshots)
      .values({
        teamId: t.teamId,
        day,
        projectId: t.projectA,
        open: 0,
        overdue: 0,
        done: 0,
        health: "grey",
        reason: { kind: "nothing_open" },
      });

  it("goes back as far as the plan allows and no further", async () => {
    const t = await freeTeam("Plan history");
    const day = today({});
    await snapshot(t, addDays(day, -(FREE.mapHistoryDays + 10)));
    await snapshot(t, addDays(day, -1));
    const within = await history(t, addDays(day, -(FREE.mapHistoryDays - 1)));
    expect(within.status).toBe(200);
    const atLine = await history(t, addDays(day, -FREE.mapHistoryDays));
    expect(atLine.status).toBe(200);
    // The older snapshot is kept, but the map only offers days back to the line.
    expect(((await atLine.json()) as { oldestDay: string }).oldestDay).toBe(
      addDays(day, -FREE.mapHistoryDays),
    );
    const past = await history(t, addDays(day, -(FREE.mapHistoryDays + 1)));
    expect(past.status).toBe(409);
    expect(await past.json()).toEqual(errorBody("plan_limit_history"));
    const kept = await db()
      .select({ n: count() })
      .from(mapSnapshots)
      .where(eq(mapSnapshots.teamId, t.teamId));
    expect(kept[0]?.n).toBe(2);
  });

  it("opens the older days on the Team plan, and closes them again when it ends", async () => {
    const t = await makeTeam("Plan history team");
    const old = addDays(today({}), -(FREE.mapHistoryDays + 5));
    await snapshot(t, old);
    expect((await history(t, old)).status).toBe(200);
    await setPlan(t, "team", Date.now() - 1000);
    expect((await history(t, old)).status).toBe(409);
  });
});

describe("GET /api/team/usage", () => {
  it("shows the owner each limit, what's used and what the next plan gives", async () => {
    const t = await freeTeam("Plan usage");
    await as(t.adminId, "/api/members", { body: { name: "G", email: email(), role: "guest" } });
    const res = await as(t.adminId, "/api/team/usage");
    expect(res.status).toBe(200);
    const usage = usageResponseSchema.parse(await res.json());
    expect(usage).toMatchObject({ plan: "free", stored: "free", expired: false, next: "team" });
    const row = (key: string) => usage.limits.find((l) => l.key === key);
    expect(row("members")).toEqual({
      key: "members",
      used: 3,
      limit: FREE.members,
      next: TEAM.members,
    });
    expect(row("guests")).toMatchObject({ used: 1, limit: FREE.guests });
    expect(row("mapHistoryDays")).toMatchObject({ used: null, limit: FREE.mapHistoryDays });
    expect(row("shareLinks")).toMatchObject({ used: 0 });
  });

  it("says when a plan has ended", async () => {
    const t = await expiredTeam("Plan usage ended");
    const usage = usageResponseSchema.parse(await (await as(t.adminId, "/api/team/usage")).json());
    expect(usage).toMatchObject({ plan: "free", stored: "team", expired: true, next: "team" });
  });

  it("is the owner's alone", async () => {
    const t = await makeTeam("Plan usage roles");
    const admin = await t.addMember("Admin two", "admin");
    expect((await as(admin, "/api/team/usage")).status).toBe(404);
    expect((await as(t.memberId, "/api/team/usage")).status).toBe(404);
    const usage = usageResponseSchema.parse(await (await as(t.adminId, "/api/team/usage")).json());
    expect(usage.next).toBeNull();
  });
});

describe("granting a plan by hand", () => {
  it("reads the script's arguments strictly", () => {
    const ok = parseGrantPlanArgs([
      "--env",
      "staging",
      "--team",
      "kovaan",
      "--plan",
      "team",
      "--until",
      "2027-12-31",
    ]);
    expect(ok).toEqual({ env: "staging", team: "kovaan", plan: "team", until: "2027-12-31" });
    const bad = (argv: string[]) => () => parseGrantPlanArgs(argv);
    expect(bad(["--env", "prod", "--team", "k", "--plan", "team"])).toThrow(/--env/);
    expect(bad(["--env", "staging", "--team", "k'; DROP", "--plan", "team"])).toThrow(/--team/);
    expect(bad(["--env", "staging", "--team", "k", "--plan", "gold"])).toThrow(/--plan/);
    expect(bad(["--env", "staging", "--team", "k", "--plan", "team", "--until", "31/12"])).toThrow(
      /--until/,
    );
    expect(
      bad(["--env", "staging", "--team", "k", "--plan", "free", "--until", "2027-01-01"]),
    ).toThrow(/free/);
    expect(bad(["--env", "staging", "--team", "k", "--plan", "team", "--extra"])).toThrow(
      /Unknown/,
    );
  });

  it("puts the team on the plan through the end of that day on its clock, with an audit row", async () => {
    const t = await freeTeam("Plan grant");
    const now = Date.now();
    const until = addDays(zonedDay(now, "Asia/Kolkata"), 30);
    for (const statement of grantPlanStatements(
      { id: t.teamId, timezone: "Asia/Kolkata" },
      "team",
      until,
      now,
    )) {
      await env.DB.prepare(statement).run();
    }
    const [row] = await db().select().from(teams).where(eq(teams.id, t.teamId));
    expect(row?.plan).toBe("team");
    expect(zonedDay((row?.planUntil ?? 0) - 1, "Asia/Kolkata")).toBe(until);
    expect(zonedDay(row?.planUntil ?? 0, "Asia/Kolkata")).toBe(addDays(until, 1));
    const audit = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, t.teamId), eq(auditLog.action, "team.plan_granted")));
    expect(audit).toHaveLength(1);
    expect((await add(t, "member")).status).toBe(201);
  });

  it("refuses an end date that has already passed, and takes a team back to free with no end", async () => {
    const now = Date.now();
    const team = { id: "x", timezone: "Asia/Kolkata" };
    expect(() =>
      grantPlanStatements(team, "team", addDays(zonedDay(now, team.timezone), -1), now),
    ).toThrow();
    expect(grantPlanStatements(team, "free", null, now)[0]).toContain("plan_until = NULL");
  });
});
