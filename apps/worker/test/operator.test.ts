import {
  OPERATOR_ACTIONS,
  operatorAuditResponseSchema,
  operatorGalleryResponseSchema,
  operatorMeSchema,
  operatorTeamResponseSchema,
  operatorTeamsResponseSchema,
  operatorWaitlistResponseSchema,
} from "@tishu/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { buildSeed } from "../src/db/seed";
import {
  aiUsage,
  attachments,
  auditLog,
  operatorAudit,
  operatorSessions,
  teams,
  galleryTemplates,
  waitlist,
} from "../src/db/schema";
import { requestsLast7Days } from "../src/operator/requests";
import { as, call, db, errorBody, makeTeam, randomIp, signIn } from "./helpers";
import { cookieFrom, googleSignIn } from "./google";

// Step 5.07's "Done when": a non-operator gets a 404 everywhere under /api/operator, no operator answer carries a
// team's content, and every operator action is in the operator audit log.

const OPERATOR = "operator@tishu.test";
const SAME_ORIGIN = { origin: "https://tishu.test" };

afterEach(() => {
  vi.restoreAllMocks();
});

/** Signs in to the console through the real Google flow and returns the operator cookie's value. */
async function operatorCookie(email = OPERATOR) {
  const result = await googleSignIn(email, {
    forOperator: true,
    sub: `sub-${crypto.randomUUID()}`,
  });
  if (!result.operator) throw new Error(`Operator sign-in failed: ${result.location}`);
  return result.operator;
}

type Opts = { method?: string; body?: unknown; headers?: Record<string, string> };

/** Calls /api/operator with an operator cookie, the way the browser does (same-origin writes). */
function op(cookie: string, path: string, options: Opts = {}) {
  return call(`/api/operator${path}`, {
    ...options,
    headers: {
      cookie: `tishu_operator=${cookie}`,
      ...(options.body !== undefined && SAME_ORIGIN),
      ...options.headers,
    },
  });
}

async function json<T>(res: Response, status = 200): Promise<T> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
}

const auditRows = (action: string) =>
  db().select().from(operatorAudit).where(eq(operatorAudit.action, action));

/** Every route under /api/operator, read from the app itself so a new one can't skip these tests. */
const OPERATOR_ROUTES = [...new Set(app.routes.map((r) => `${r.method} ${r.path}`))]
  .filter((key) => / \/api\/operator\//.test(key) && !key.startsWith("ALL "))
  .map((key) => key.split(" ") as [string, string]);

const withIds = (path: string) => path.replace(/:[a-zA-Z]+/g, () => ulid());

function send(method: string, path: string, headers: Record<string, string> = {}) {
  return call(withIds(path), {
    method,
    headers: { ...SAME_ORIGIN, ...headers },
    ...(method === "POST" && { body: { plan: "team", until: null, reason: "x" } }),
  });
}

describe("who gets in", () => {
  it("has the routes this test expects", () => {
    expect(OPERATOR_ROUTES.map(([m, p]) => `${m} ${p}`).sort()).toEqual([
      "GET /api/operator/audit",
      "GET /api/operator/gallery",
      "GET /api/operator/me",
      "GET /api/operator/teams",
      "GET /api/operator/teams/:id",
      "GET /api/operator/waitlist",
      "POST /api/operator/gallery/:id/approve",
      "POST /api/operator/gallery/:id/reject",
      "POST /api/operator/gallery/:id/remove",
      "POST /api/operator/signout",
      "POST /api/operator/status",
      "POST /api/operator/status/clear",
      "POST /api/operator/teams/:id/plan",
      "POST /api/operator/teams/:id/suspend",
      "POST /api/operator/teams/:id/unsuspend",
      "POST /api/operator/waitlist/:id/approve",
    ]);
  });

  it.each(OPERATOR_ROUTES)("%s %s is a 404 with no operator session", async (method, path) => {
    const res = await send(method, path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(errorBody("not_found"));
  });

  it.each(OPERATOR_ROUTES)(
    "%s %s is a 404 for a team owner, by token or cookie",
    async (method, path) => {
      const team = await makeTeam();
      const { token } = await signIn(team.adminId);
      const ways: Record<string, string>[] = [
        { authorization: `Bearer ${token}` },
        { cookie: `tishu_session=${token}` },
      ];
      for (const headers of ways) {
        const res = await send(method, path, headers);
        expect(res.status, JSON.stringify(headers)).toBe(404);
      }
    },
  );

  it.each(OPERATOR_ROUTES)(
    "%s %s is a 404 with a made-up operator cookie",
    async (method, path) => {
      const res = await send(method, path, { cookie: `tishu_operator=${"a".repeat(43)}` });
      expect(res.status).toBe(404);
      // The browser is told to forget it.
      expect(res.headers.getSetCookie().some((c) => c.startsWith("tishu_operator=;"))).toBe(true);
    },
  );

  it("is a 404 once the session has ended, or the address has left OPERATOR_EMAILS", async () => {
    const expired = await operatorCookie();
    await db()
      .update(operatorSessions)
      .set({ expiresAt: Date.now() - 1 })
      .where(eq(operatorSessions.email, OPERATOR));
    expect((await op(expired, "/me")).status).toBe(404);

    const removed = await operatorCookie("second.op@tishu.test");
    const before = await db()
      .select()
      .from(operatorSessions)
      .where(eq(operatorSessions.email, "second.op@tishu.test"));
    expect(before).toHaveLength(1);
    const res = await app.fetch(
      new Request("https://tishu.test/api/operator/me", {
        headers: { cookie: `tishu_operator=${removed}`, "cf-connecting-ip": randomIp() },
      }),
      { ...env, OPERATOR_EMAILS: OPERATOR },
    );
    expect(res.status).toBe(404);
    // Its session is gone for good, not just refused this once.
    const after = await db()
      .select()
      .from(operatorSessions)
      .where(eq(operatorSessions.email, "second.op@tishu.test"));
    expect(after).toEqual([]);
  });

  it("counts unknown callers against the signed-out limit", async () => {
    const from = { "cf-connecting-ip": randomIp() };
    let limited = false;
    for (let i = 0; i < 100 && !limited; i += 1) {
      limited = (await call("/api/operator/me", { headers: from })).status === 429;
    }
    expect(limited).toBe(true);
  });

  it("refuses an operator's write from another site", async () => {
    const cookie = await operatorCookie();
    const team = await makeTeam();
    const res = await op(cookie, `/teams/${team.teamId}/suspend`, {
      body: { reason: "test" },
      headers: { origin: "https://evil.test" },
    });
    expect(res.status).toBe(403);
    // And with no Origin at all, since the request carries the operator cookie.
    const bare = await call(`/api/operator/teams/${team.teamId}/suspend`, {
      body: { reason: "test" },
      headers: { cookie: `tishu_operator=${cookie}` },
    });
    expect(bare.status).toBe(403);
  });
});

describe("signing in to the console", () => {
  it("gives an operator a short session on its own cookie, and no team session", async () => {
    const result = await googleSignIn("Operator@Tishu.test", { forOperator: true });
    expect(result.res.status).toBe(302);
    expect(result.location).toBe("/operator");
    expect(result.session).toBeUndefined();
    const header = result.res.headers.getSetCookie().find((c) => c.startsWith("tishu_operator="));
    expect(header).toBeDefined();
    expect(header).toMatch(/HttpOnly/i);
    expect(header).toMatch(/Secure/i);
    expect(header).toMatch(/SameSite=Strict/i);
    expect(header).toMatch(/Path=\/api\/operator(;|$)/);
    expect(header).toMatch(/Max-Age=3600/);
    // Its own: a team route doesn't know it.
    const cookie = result.operator ?? "";
    expect((await call("/api/me", { headers: { cookie: `tishu_session=${cookie}` } })).status).toBe(
      401,
    );

    const me = operatorMeSchema.parse(await json(await op(cookie, "/me")));
    expect(me.email).toBe(OPERATOR);
    expect(me.expiresAt - Date.now()).toBeLessThanOrEqual(60 * 60 * 1000);
    expect(me.requestCounts).toBe(false);
  });

  it("matches the address in any case, as written in OPERATOR_EMAILS", async () => {
    const cookie = await operatorCookie("SECOND.op@TISHU.test");
    expect((await op(cookie, "/me")).status).toBe(200);
  });

  it("turns away anyone else with the same answer as any failed sign-in", async () => {
    const team = await makeTeam();
    const result = await googleSignIn("someone@example.com", { forOperator: true });
    expect(result.location).toBe("/signin?error=failed");
    expect(result.operator).toBeUndefined();
    expect(result.session).toBeUndefined();
    expect(team.teamId).toBeTruthy();
    const sessions = await db()
      .select()
      .from(operatorSessions)
      .where(eq(operatorSessions.email, "someone@example.com"));
    expect(sessions).toEqual([]);
  });

  it("needs Google to have verified the address", async () => {
    const result = await googleSignIn(OPERATOR, {
      forOperator: true,
      claims: { email_verified: false },
    });
    expect(result.location).toBe("/signin?error=failed");
    expect(result.operator).toBeUndefined();
  });

  it("doesn't exist when no operator is set", async () => {
    const res = await app.fetch(
      new Request("https://tishu.test/api/auth/google/start?for=operator", {
        headers: { "cf-connecting-ip": randomIp() },
      }),
      { ...env, OPERATOR_EMAILS: "" },
    );
    expect(res.status).toBe(404);
    expect(cookieFrom(res, "tishu_google")).toBeUndefined();
  });

  it("is audited, and signing out ends the session", async () => {
    const cookie = await operatorCookie();
    const signedIn = await auditRows("operator.signed_in");
    expect(signedIn.some((row) => row.operatorEmail === OPERATOR)).toBe(true);

    const res = await op(cookie, "/signout", { body: {} });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("tishu_operator=;"))).toBe(true);
    expect((await op(cookie, "/me")).status).toBe(404);
    expect((await auditRows("operator.signed_out")).length).toBeGreaterThan(0);
  });
});

// Words that only a team's own work contains. If one shows up in any operator answer, content leaked.
const MARK = `zq${crypto.randomUUID().slice(0, 8)}`;

/** A team with something in every kind of content the console must never show. */
async function teamWithContent() {
  const team = await makeTeam(`Numbers Team ${crypto.randomUUID().slice(0, 6)}`);
  await team.addMember(`Person ${MARK}`, "member");
  await team.addMember(`Guest ${MARK}`, "guest");
  const task = await as(team.adminId, "/api/tasks", {
    body: { projectId: team.projectA, title: `Task ${MARK}`, details: `Details ${MARK}` },
  });
  expect(task.status).toBe(201);
  const taskId = ((await task.json()) as { id: string }).id;
  expect(
    (await as(team.adminId, `/api/tasks/${taskId}/comments`, { body: { body: `Comment ${MARK}` } }))
      .status,
  ).toBe(201);
  expect(
    (
      await as(team.adminId, "/api/guides", {
        body: { projectId: team.projectA, title: `Guide ${MARK}`, body: `Guide body ${MARK}` },
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await as(team.adminId, "/api/captures", {
        body: { title: `Capture ${MARK}`, details: `Capture details ${MARK}` },
      })
    ).status,
  ).toBe(201);
  await db()
    .insert(attachments)
    .values({
      id: ulid(),
      teamId: team.teamId,
      taskId,
      r2Key: `team/${team.teamId}/task/${taskId}/x`,
      filename: `File ${MARK}.pdf`,
      size: 2048,
      type: "application/pdf",
      uploadedBy: team.adminId,
      createdAt: Date.now(),
    });
  await db().update(teams).set({ storageBytes: 2048 }).where(eq(teams.id, team.teamId));
  await db().insert(aiUsage).values({
    id: ulid(),
    teamId: team.teamId,
    memberId: team.adminId,
    feature: "task_draft",
    model: "claude-test",
    estimatedCost: 12_345,
    outcome: "ok",
    at: Date.now(),
  });
  return team;
}

/** Every text value in the columns that hold a team's work, across every team in the database. */
async function contentStrings() {
  const columns: Record<string, string[]> = {
    tasks: ["title", "details", "done_example_md"],
    guides: ["title", "body_md"],
    guide_versions: ["body_md"],
    comments: ["body"],
    attachments: ["filename"],
    captures: ["title", "details"],
    capture_files: ["filename"],
    prompts: ["title"],
    prompt_versions: ["body", "note"],
    checkins: ["done", "blocked", "next"],
    decisions: ["title", "decision_md", "why_md"],
    goals: ["title", "why_md"],
    projects: ["name"],
    members: ["name", "email", "handover_md"],
    templates: ["title"],
    submissions: ["note_md"],
    reviews: ["note_md"],
    weekly_reviews: ["notes_md"],
    task_questions: ["question", "answer", "quote"],
    checklist_items: ["label"],
  };
  const found = new Set<string>();
  for (const [table, names] of Object.entries(columns)) {
    for (const name of names) {
      const { results } = await env.DB.prepare(
        `SELECT DISTINCT "${name}" AS v FROM "${table}" WHERE "${name}" IS NOT NULL`,
      ).all<{ v: unknown }>();
      for (const { v } of results) if (typeof v === "string") found.add(v);
    }
  }
  return found;
}

describe("numbers, not content", () => {
  it("no operator answer carries a team's work, and every answer has only the documented fields", async () => {
    await env.DB.batch(buildSeed(Date.now()).map((statement) => env.DB.prepare(statement)));
    const team = await teamWithContent();
    await db()
      .insert(waitlist)
      .values({
        id: ulid(),
        email: `w-${MARK}@example.com`,
        teamSize: "2-5",
        note: "Hi",
        createdAt: Date.now(),
      });
    const cookie = await operatorCookie();

    const answers: unknown[] = [];
    const keep = async <T>(res: Response, parse: (value: unknown) => T) => {
      const body = await json<unknown>(res);
      answers.push(body);
      return parse(body);
    };

    await keep(await op(cookie, "/me"), (v) => operatorMeSchema.parse(v));
    const list = await keep(await op(cookie, "/teams"), (v) =>
      operatorTeamsResponseSchema.parse(v),
    );
    expect(list.teams.some((t) => t.id === team.teamId)).toBe(true);
    await keep(await op(cookie, `/teams?q=${encodeURIComponent("Numbers Team")}`), (v) =>
      operatorTeamsResponseSchema.parse(v),
    );
    await keep(await op(cookie, `/teams?q=${encodeURIComponent(MARK)}`), (v) =>
      operatorTeamsResponseSchema.parse(v),
    );
    for (const t of list.teams) {
      await keep(await op(cookie, `/teams/${t.id}`), (v) => operatorTeamResponseSchema.parse(v));
    }
    await keep(
      await op(cookie, `/teams/${team.teamId}/plan`, {
        body: { plan: "team", until: null, reason: "Pilot" },
      }),
      (v) => operatorTeamResponseSchema.parse(v),
    );
    await keep(
      await op(cookie, `/teams/${team.teamId}/suspend`, { body: { reason: "Check" } }),
      (v) => operatorTeamResponseSchema.parse(v),
    );
    await keep(
      await op(cookie, `/teams/${team.teamId}/unsuspend`, { body: { reason: "Check done" } }),
      (v) => operatorTeamResponseSchema.parse(v),
    );
    await keep(await op(cookie, "/waitlist"), (v) => operatorWaitlistResponseSchema.parse(v));
    await keep(await op(cookie, "/waitlist?status=approved"), (v) =>
      operatorWaitlistResponseSchema.parse(v),
    );
    await keep(await op(cookie, "/audit"), (v) => operatorAuditResponseSchema.parse(v));
    // The gallery queue shows only public copies a team chose to submit; this team submitted none.
    await keep(await op(cookie, "/gallery?status=pending"), (v) =>
      operatorGalleryResponseSchema.parse(v),
    );

    const text = JSON.stringify(answers);
    expect(text).not.toContain(`Task ${MARK}`);
    expect(text).not.toContain(`Person ${MARK}`);
    // The marker appears nowhere except the waitlist address, which isn't a team's.
    expect(text.split(MARK).length - 1).toBe(
      JSON.stringify(answers).split(`w-${MARK}@example.com`).length - 1,
    );

    const teamNames = list.teams.map((t) => t.name);
    for (const value of await contentStrings()) {
      // Short words and a team's own name ("Team", "Kovalam Labs") can't tell content from a label.
      if (value.length < 8 || teamNames.some((name) => name.includes(value))) continue;
      expect(text.includes(value), `operator answers contain "${value}"`).toBe(false);
    }
  });

  it("shows the numbers: seats, guests, storage, AI spend this month and the last active day", async () => {
    const team = await teamWithContent();
    const cookie = await operatorCookie();
    const { team: summary } = operatorTeamResponseSchema.parse(
      await json(await op(cookie, `/teams/${team.teamId}`)),
    );
    // Owner, lead and member from makeTeam, plus the one added: the guest is counted on its own.
    expect(summary.members).toBe(4);
    expect(summary.guests).toBe(1);
    expect(summary.storageBytes).toBe(2048);
    expect(summary.aiMonthMicros).toBe(12_345);
    expect(summary.lastActiveDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(summary.requests7d).toBeNull();
    expect(summary.suspendedAt).toBeNull();
  });

  it("is a 404 for a team that doesn't exist", async () => {
    const cookie = await operatorCookie();
    expect((await op(cookie, `/teams/${ulid()}`)).status).toBe(404);
    expect((await op(cookie, `/teams/${ulid()}/suspend`, { body: { reason: "x" } })).status).toBe(
      404,
    );
  });
});

describe("suspending a team", () => {
  it("makes it read-only for everyone in it until it is restored", async () => {
    const team = await makeTeam();
    const cookie = await operatorCookie();
    const suspended = operatorTeamResponseSchema.parse(
      await json(
        await op(cookie, `/teams/${team.teamId}/suspend`, { body: { reason: "Abuse report" } }),
      ),
    );
    expect(suspended.team.suspendedAt).not.toBeNull();

    const write = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Blocked" },
    });
    expect(write.status).toBe(403);
    expect(await write.json()).toEqual(errorBody("team_suspended"));
    expect((await as(team.internId, "/api/tasks")).status).toBe(200);
    const me = (await (await as(team.adminId, "/api/me")).json()) as { suspended: boolean };
    expect(me.suspended).toBe(true);
    // Their own account still works.
    expect(
      (await as(team.adminId, "/api/me/preferences", { method: "PATCH", body: {} })).status,
    ).not.toBe(403);

    expect(
      (await op(cookie, `/teams/${team.teamId}/suspend`, { body: { reason: "Again" } })).status,
    ).toBe(409);

    await json(
      await op(cookie, `/teams/${team.teamId}/unsuspend`, { body: { reason: "Resolved" } }),
    );
    const after = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Allowed again" },
    });
    expect(after.status).toBe(201);
    expect(
      ((await (await as(team.adminId, "/api/me")).json()) as { suspended: boolean }).suspended,
    ).toBe(false);
    expect(
      (await op(cookie, `/teams/${team.teamId}/unsuspend`, { body: { reason: "Again" } })).status,
    ).toBe(409);

    // The team's own audit log says what happened, with the operator as the one who did it.
    const lines = await db()
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.teamId, team.teamId), eq(auditLog.targetId, team.teamId)));
    expect(lines.map((line) => line.action).sort()).toEqual(["team.suspended", "team.unsuspended"]);
    expect(lines.every((line) => line.actorId === null)).toBe(true);
  });

  it("needs a reason", async () => {
    const team = await makeTeam();
    const cookie = await operatorCookie();
    expect((await op(cookie, `/teams/${team.teamId}/suspend`, { body: {} })).status).toBe(400);
    expect(
      (await op(cookie, `/teams/${team.teamId}/suspend`, { body: { reason: "" } })).status,
    ).toBe(400);
  });
});

describe("granting a plan", () => {
  it("sets the plan and the day it ends", async () => {
    const team = await makeTeam();
    const cookie = await operatorCookie();
    const { team: summary } = operatorTeamResponseSchema.parse(
      await json(
        await op(cookie, `/teams/${team.teamId}/plan`, {
          body: { plan: "team", until: "2099-01-31", reason: "Pilot" },
        }),
      ),
    );
    expect(summary.storedPlan).toBe("team");
    expect(summary.plan).toBe("team");
    expect(summary.planUntil).not.toBeNull();
  });

  it("refuses a day already past, and a team that pays through billing", async () => {
    const team = await makeTeam();
    const cookie = await operatorCookie();
    const past = await op(cookie, `/teams/${team.teamId}/plan`, {
      body: { plan: "team", until: "2001-01-01", reason: "Pilot" },
    });
    expect(past.status).toBe(400);
    expect(await past.json()).toEqual(errorBody("operator_until_past"));

    await db().update(teams).set({ billingStatus: "active" }).where(eq(teams.id, team.teamId));
    const paying = await op(cookie, `/teams/${team.teamId}/plan`, {
      body: { plan: "free", until: null, reason: "Downgrade" },
    });
    expect(paying.status).toBe(409);
    expect(await paying.json()).toEqual(errorBody("operator_billing_active"));
  });
});

describe("the waitlist", () => {
  it("approves an address once, and tells them by email", async () => {
    const id = ulid();
    const email = `wait-${crypto.randomUUID().slice(0, 8)}@example.com`;
    await db()
      .insert(waitlist)
      .values({ id, email, teamSize: "6-15", note: "", createdAt: Date.now() });
    const cookie = await operatorCookie();

    const waiting = operatorWaitlistResponseSchema.parse(await json(await op(cookie, "/waitlist")));
    expect(waiting.entries.some((entry) => entry.id === id)).toBe(true);

    const sent: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith("https://resend.test")) throw new Error(`Unexpected fetch to ${url}`);
      sent.push(String(init?.body ?? ""));
      return new Response(JSON.stringify({ id: "email-1" }), {
        headers: { "content-type": "application/json" },
      });
    });
    const approved = await json<{ ok: boolean; emailed: boolean }>(
      await op(cookie, `/waitlist/${id}/approve`, { body: {} }),
    );
    expect(approved).toEqual({ ok: true, emailed: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain(email);

    const [row] = await db().select().from(waitlist).where(eq(waitlist.id, id));
    expect(row?.approvedAt).not.toBeNull();
    const again = await op(cookie, `/waitlist/${id}/approve`, { body: {} });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual(errorBody("operator_already_approved"));

    const done = operatorWaitlistResponseSchema.parse(
      await json(await op(cookie, "/waitlist?status=approved")),
    );
    expect(done.entries.some((entry) => entry.id === id)).toBe(true);
  });
});

describe("the operator audit log", () => {
  /** One way to make each change, so every write route is shown to leave a line. */
  /** A submitted public copy waiting in, or already through, the operator's queue. */
  const galleryRow = async (status: "pending" | "approved") => {
    const team = await makeTeam();
    const id = ulid();
    await db()
      .insert(galleryTemplates)
      .values({
        id,
        teamId: team.teamId,
        publicId: id.padEnd(22, "x"),
        title: "Week one",
        category: "onboarding",
        summary: "",
        kind: "template",
        steps: [],
        status,
        createdAt: Date.now(),
      });
    return id;
  };

  const ACTION_FOR: Record<string, { action: string; run: (cookie: string) => Promise<Response> }> =
    {
      "POST /api/operator/signout": {
        action: "operator.signed_out",
        run: (cookie) => op(cookie, "/signout", { body: {} }),
      },
      "POST /api/operator/teams/:id/plan": {
        action: "team.plan_granted",
        run: async (cookie) => {
          const team = await makeTeam();
          return op(cookie, `/teams/${team.teamId}/plan`, {
            body: { plan: "team", until: null, reason: "Audit" },
          });
        },
      },
      "POST /api/operator/teams/:id/suspend": {
        action: "team.suspended",
        run: async (cookie) => {
          const team = await makeTeam();
          return op(cookie, `/teams/${team.teamId}/suspend`, { body: { reason: "Audit" } });
        },
      },
      "POST /api/operator/teams/:id/unsuspend": {
        action: "team.unsuspended",
        run: async (cookie) => {
          const team = await makeTeam();
          await op(cookie, `/teams/${team.teamId}/suspend`, { body: { reason: "Audit" } });
          return op(cookie, `/teams/${team.teamId}/unsuspend`, { body: { reason: "Audit" } });
        },
      },
      "POST /api/operator/waitlist/:id/approve": {
        action: "waitlist.approved",
        run: async (cookie) => {
          const id = ulid();
          await db()
            .insert(waitlist)
            .values({
              id,
              email: `a-${id.toLowerCase()}@example.com`,
              teamSize: "1",
              note: "",
              createdAt: Date.now(),
            });
          vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response(JSON.stringify({ id: "e" }), {
              headers: { "content-type": "application/json" },
            }),
          );
          return op(cookie, `/waitlist/${id}/approve`, { body: {} });
        },
      },
      "POST /api/operator/gallery/:id/approve": {
        action: "gallery.approved",
        run: async (cookie) =>
          op(cookie, `/gallery/${await galleryRow("pending")}/approve`, { body: {} }),
      },
      "POST /api/operator/gallery/:id/reject": {
        action: "gallery.rejected",
        run: async (cookie) =>
          op(cookie, `/gallery/${await galleryRow("pending")}/reject`, {
            body: { reason: "Audit" },
          }),
      },
      "POST /api/operator/gallery/:id/remove": {
        action: "gallery.removed",
        run: async (cookie) =>
          op(cookie, `/gallery/${await galleryRow("approved")}/remove`, {
            body: { reason: "Audit" },
          }),
      },
      "POST /api/operator/status": {
        action: "status.note_set",
        run: (cookie) => op(cookie, "/status", { body: { message: "Audit", level: "info" } }),
      },
      "POST /api/operator/status/clear": {
        action: "status.note_cleared",
        run: async (cookie) => {
          await op(cookie, "/status", { body: { message: "Audit", level: "info" } });
          return op(cookie, "/status/clear", { body: {} });
        },
      },
    };

  it("has a line for every operator write route", () => {
    const writes = OPERATOR_ROUTES.filter(([method]) => method !== "GET").map(
      ([m, p]) => `${m} ${p}`,
    );
    expect(writes.sort()).toEqual(Object.keys(ACTION_FOR).sort());
    // And every action the console can take is one of these, or signing in.
    expect(
      [...Object.values(ACTION_FOR).map((a) => a.action), "operator.signed_in"].sort(),
    ).toEqual([...OPERATOR_ACTIONS].sort());
  });

  it.each(Object.entries(ACTION_FOR))(
    "%s writes an audit line",
    async (_route, { action, run }) => {
      const cookie = await operatorCookie();
      const before = Date.now();
      const res = await run(cookie);
      expect(res.status, await res.clone().text()).toBe(200);
      const rows = (await auditRows(action)).filter((row) => row.at >= before);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((row) => row.operatorEmail === OPERATOR)).toBe(true);
    },
  );

  it("lists the lines newest first, readable only by operators", async () => {
    const cookie = await operatorCookie();
    const team = await makeTeam();
    await op(cookie, `/teams/${team.teamId}/suspend`, { body: { reason: "Newest" } });
    const audit = operatorAuditResponseSchema.parse(await json(await op(cookie, "/audit")));
    const first = audit.entries[0];
    expect(first?.action).toBe("team.suspended");
    expect(first?.teamId).toBe(team.teamId);
    expect(first?.detail).toMatchObject({ reason: "Newest" });
  });
});

describe("request counts", () => {
  it("writes one data point per signed-in request, keyed by team", async () => {
    const team = await makeTeam();
    const { token } = await signIn(team.adminId);
    const writeDataPoint = vi.fn();
    const res = await app.fetch(
      new Request("https://tishu.test/api/me", {
        headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": randomIp() },
      }),
      { ...env, REQUEST_COUNTS: { writeDataPoint } },
    );
    expect(res.status).toBe(200);
    expect(writeDataPoint).toHaveBeenCalledWith({ indexes: [team.teamId], doubles: [1] });
  });

  it("reads the last 7 days back from Analytics Engine, and only ever puts well-formed ids in the query", async () => {
    const ids = [ulid(), ulid()];
    const countingEnv = {
      ...env,
      REQUEST_COUNTS: { writeDataPoint: vi.fn() },
      ANALYTICS_ACCOUNT_ID: "acct",
      ANALYTICS_API_TOKEN: "token-not-real",
    };
    let sql = "";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      sql = String(init?.body ?? "");
      return new Response(JSON.stringify({ data: [{ team: ids[0], requests: "41.6" }] }), {
        headers: { "content-type": "application/json" },
      });
    });
    const counts = await requestsLast7Days(countingEnv, [...ids, "x' OR 1=1 --"]);
    expect(counts?.get(ids[0] ?? "")).toBe(42);
    expect(counts?.get(ids[1] ?? "")).toBe(0);
    expect(sql).not.toContain("OR 1=1");

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("no", { status: 500 }));
    expect(await requestsLast7Days(countingEnv, ids)).toBeNull();
    expect(await requestsLast7Days(env, ids)).toBeNull();
  });
});
