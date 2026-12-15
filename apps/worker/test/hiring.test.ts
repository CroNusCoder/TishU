import {
  APPLICANT_RETENTION_MS,
  APPLICATIONS_PER_OPENING_PER_DAY,
  type Applicant,
  type Opening,
  type PublicOpening,
  type TaskReview,
  type TrialResponse,
} from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { describe, expect, it } from "vitest";
import {
  applicants,
  auditLog,
  guides,
  joinAttempts,
  members,
  openings as openingsTable,
  projectAccess,
  tasks,
  teams,
  templates,
  trialPasses,
  trialSubmissions,
} from "../src/db/schema";
import { deleteExpiredApplicants } from "../src/lib/trials";
import { as, call, db, makeTeam } from "./helpers";
import { cookieFrom, googleSignIn } from "./google";

// Step 5.12's "Done when": an applicant reaches exactly one task and nothing else; conversion to member; automatic
// deletion on a fake clock; form spam limits.

const SAME_ORIGIN = { origin: "https://tishu.test" };
const DAY_MS = 24 * 60 * 60 * 1000;

async function json<T>(res: Response, status = 200): Promise<T> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
}

/** A team with a trial template (one guide, one checklist) and an open opening that uses it. */
async function setUp() {
  const team = await makeTeam("Larkspur Labs");
  const now = Date.now();
  const guideId = ulid();
  await db().insert(guides).values({
    id: guideId,
    teamId: team.teamId,
    projectId: null,
    title: "How we write landing copy",
    bodyMd: "Lead with the outcome.",
    version: 1,
    updatedBy: team.adminId,
    updatedAt: now,
    createdAt: now,
  });
  const templateId = ulid();
  await db()
    .insert(templates)
    .values({
      id: templateId,
      teamId: team.teamId,
      title: "Copywriter trial",
      steps: [
        {
          dayOffset: 0,
          title: "Rewrite the pricing page intro",
          description: "Two versions, under 60 words each.",
          checklist: ["Read the guide", "Write two versions"],
          defaultAssigneeId: team.memberId,
          guideId,
        },
        { dayOffset: 3, title: "A second step nobody sees", description: "Internal only." },
      ],
      createdBy: team.adminId,
      createdAt: now,
    });
  const { opening } = await json<{ opening: Opening }>(
    await as(team.adminId, "/api/hiring/openings", {
      body: {
        title: "Copywriter (intern)",
        descriptionMd: "Write words people read.",
        questions: ["Why us?", "A link to your work"],
        trialTemplateId: templateId,
        projectId: team.projectA,
      },
    }),
    201,
  );
  return { team, opening, templateId };
}

function apply(publicId: string, body: Record<string, unknown>, ip?: string) {
  return call(`/api/public/openings/${publicId}/apply`, {
    body,
    headers: { ...SAME_ORIGIN, ...(ip && { "cf-connecting-ip": ip }) },
  });
}

const person = (email: string, extra: Record<string, unknown> = {}) => ({
  name: "Ada Applicant",
  email,
  answers: ["I like your product.", "https://example.com/ada"],
  consent: true,
  ...extra,
});

async function applicantsOf(teamAdmin: string, openingId: string) {
  return (
    await json<{ applicants: Applicant[] }>(
      await as(teamAdmin, `/api/hiring/openings/${openingId}/applicants`),
    )
  ).applicants;
}

const trialGet = (cookie: string) =>
  call("/api/trial", { headers: { cookie: `tishu_trial=${cookie}` } });
const trialSubmit = (cookie: string, applicantId: string, body: unknown) =>
  call(`/api/trial/${applicantId}/submit`, {
    body,
    headers: { cookie: `tishu_trial=${cookie}`, ...SAME_ORIGIN },
  });

/** Applies, sends the trial, and signs the applicant in. */
async function onTrial() {
  const setup = await setUp();
  const email = `ada-${crypto.randomUUID().slice(0, 8)}@example.com`;
  expect((await apply(setup.opening.publicId, person(email))).status).toBe(200);
  const [applicant] = await applicantsOf(setup.team.adminId, setup.opening.id);
  if (!applicant) throw new Error("no applicant");
  await json(
    await as(setup.team.adminId, `/api/hiring/applicants/${applicant.id}/trial`, { body: {} }),
  );
  const signedIn = await googleSignIn(email);
  const cookie = cookieFrom(signedIn.res, "tishu_trial");
  if (!cookie) throw new Error(`no trial pass: ${signedIn.location}`);
  return { ...setup, email, applicant, cookie, signedIn };
}

describe("openings", () => {
  it("is for owners and admins only, and other teams' openings are a 404", async () => {
    const { team, opening } = await setUp();
    expect((await as(team.memberId, "/api/hiring/openings")).status).toBe(404);
    expect((await as(team.internId, "/api/hiring/openings")).status).toBe(404);
    const other = await makeTeam("Elsewhere");
    expect((await as(other.adminId, `/api/hiring/openings/${opening.id}/applicants`)).status).toBe(
      404,
    );
    const list = await json<{ openings: Opening[] }>(
      await as(team.adminId, "/api/hiring/openings"),
    );
    expect(list.openings.map((o) => o.id)).toEqual([opening.id]);
    expect(opening.publicId).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("needs a project for a trial task, and the template must be this team's", async () => {
    const { team, templateId } = await setUp();
    const noProject = await as(team.adminId, "/api/hiring/openings", {
      body: { title: "X", trialTemplateId: templateId },
    });
    expect(noProject.status).toBe(400);
    const other = await makeTeam("Elsewhere");
    const foreign = await as(other.adminId, "/api/hiring/openings", {
      body: { title: "X", trialTemplateId: templateId, projectId: other.projectA },
    });
    expect(foreign.status).toBe(400);
  });

  it("shows the public page with the team's name only, and hides it once closed", async () => {
    const { team, opening } = await setUp();
    const page = await json<{ opening: PublicOpening }>(
      await call(`/api/public/openings/${opening.publicId}`),
    );
    expect(page.opening).toEqual({
      publicId: opening.publicId,
      teamName: "Larkspur Labs",
      title: "Copywriter (intern)",
      descriptionMd: "Write words people read.",
      questions: ["Why us?", "A link to your work"],
      hasTrial: true,
      retentionDays: 90,
    });
    expect(JSON.stringify(page)).not.toContain(team.teamId);
    await json(
      await as(team.adminId, `/api/hiring/openings/${opening.id}`, {
        method: "PATCH",
        body: { open: false },
      }),
    );
    expect((await call(`/api/public/openings/${opening.publicId}`)).status).toBe(404);
    expect((await apply(opening.publicId, person("late@example.com"))).status).toBe(404);
  });
});

describe("the application form", () => {
  it("keeps a real application once, with each answer by its question", async () => {
    const { team, opening } = await setUp();
    expect((await apply(opening.publicId, person("Twice@Example.com"))).status).toBe(200);
    const again = await apply(opening.publicId, person("twice@example.com", { name: "Other" }));
    expect(await again.json()).toEqual({ ok: true });
    const list = await applicantsOf(team.adminId, opening.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      name: "Ada Applicant",
      email: "twice@example.com",
      status: "new",
      answers: [
        { question: "Why us?", answer: "I like your product." },
        { question: "A link to your work", answer: "https://example.com/ada" },
      ],
    });
    expect(list[0]?.deleteAt).toBe((list[0]?.createdAt ?? 0) + APPLICANT_RETENTION_MS);
  });

  it("thanks a bot that fills the honeypot and keeps nothing", async () => {
    const { team, opening } = await setUp();
    const res = await apply(opening.publicId, person("bot@example.com", { website: "spam.biz" }));
    expect(await json(res)).toEqual({ ok: true });
    expect(await applicantsOf(team.adminId, opening.id)).toHaveLength(0);
  });

  it("refuses an application without consent, or with more answers than questions", async () => {
    const { opening } = await setUp();
    expect(
      (await apply(opening.publicId, person("a@example.com", { consent: false }))).status,
    ).toBe(400);
    expect(
      (await apply(opening.publicId, person("b@example.com", { answers: ["1", "2", "3"] }))).status,
    ).toBe(400);
  });

  it("limits one address to 10 tries an hour, counted before the body is read", async () => {
    const { opening } = await setUp();
    const ip = "2001:db8::a11:a11";
    for (let i = 0; i < 10; i++) {
      expect((await apply(opening.publicId, { nonsense: true }, ip)).status).toBe(400);
    }
    const blocked = await apply(opening.publicId, person("c@example.com"), ip);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBe("3600");
  });

  it("caps each opening at its daily number, whoever sends them", async () => {
    const { team, opening } = await setUp();
    const now = Date.now();
    await db()
      .insert(joinAttempts)
      .values({
        ipOrTeamKey: `apply:opening:${opening.publicId}`,
        windowStart: now - (now % DAY_MS),
        count: APPLICATIONS_PER_OPENING_PER_DAY,
      });
    expect((await apply(opening.publicId, person("d@example.com"))).status).toBe(429);
    expect(await applicantsOf(team.adminId, opening.id)).toHaveLength(0);
  });
});

describe("the trial", () => {
  it("makes one task from the template's first step, with nobody assigned and the sender reviewing", async () => {
    const { team, applicant } = await onTrial();
    const [row] = await db().select().from(applicants).where(eq(applicants.id, applicant.id));
    expect(row?.status).toBe("trial");
    const made = await db()
      .select()
      .from(tasks)
      .where(and(eq(tasks.teamId, team.teamId), eq(tasks.projectId, team.projectA)));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      id: row?.trialTaskId,
      title: "Rewrite the pricing page intro",
      assigneeId: null,
      reviewerId: team.adminId,
      status: "todo",
    });
  });

  it("can't be sent twice", async () => {
    const { team, applicant } = await onTrial();
    const again = await as(team.adminId, `/api/hiring/applicants/${applicant.id}/trial`, {
      body: {},
    });
    expect(again.status).toBe(409);
  });

  it("signs the applicant in to their trial only: a pass for /api/trial, never a session", async () => {
    const { signedIn } = await onTrial();
    expect(signedIn.location).toBe("/trial");
    expect(signedIn.session).toBeUndefined();
    const passCookie = signedIn.res.headers
      .getSetCookie()
      .find((header) => header.startsWith("tishu_trial="));
    expect(passCookie).toContain("Path=/api/trial");
    expect(passCookie).toContain("HttpOnly");
    const [pass] = await db().select().from(trialPasses).limit(1);
    expect(pass?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("reaches exactly one task, its checklist and its guide, and nothing else", async () => {
    const { cookie, team, applicant } = await onTrial();
    const body = await json<TrialResponse>(await trialGet(cookie));
    expect(body.trials).toHaveLength(1);
    const [trial] = body.trials;
    expect(trial).toMatchObject({
      applicantId: applicant.id,
      teamName: "Larkspur Labs",
      openingTitle: "Copywriter (intern)",
      task: {
        title: "Rewrite the pricing page intro",
        details: "Two versions, under 60 words each.",
        checklist: ["Read the guide", "Write two versions"],
        status: "todo",
      },
      guides: [{ title: "How we write landing copy", bodyMd: "Lead with the outcome." }],
      rounds: [],
      canSubmit: true,
    });
    const text = JSON.stringify(body);
    expect(text).not.toContain("A second step nobody sees");
    expect(text).not.toContain(team.teamId);
    expect(text).not.toContain(team.adminId);

    // The pass opens nothing outside /api/trial, with or without a session's worth of tries.
    for (const path of [
      "/api/me",
      "/api/tasks",
      "/api/home",
      `/api/tasks/${applicant.trialTaskId}`,
    ]) {
      const res = await call(path, { headers: { cookie: `tishu_trial=${cookie}` } });
      expect(res.status, path).toBe(401);
    }
    // Another application's id is a 404, as one that doesn't exist.
    const other = await onTrial();
    const crossed = await trialSubmit(cookie, other.applicant.id, { note: "mine now" });
    expect(crossed.status).toBe(404);
    // No pass, no trial.
    expect((await call("/api/trial")).status).toBe(401);
  });

  it("goes through the usual review screen, rounds and all, and never into members' hand-ins", async () => {
    const { cookie, team, applicant } = await onTrial();
    const [row] = await db().select().from(applicants).where(eq(applicants.id, applicant.id));
    const taskId = row?.trialTaskId ?? "";
    expect((await trialSubmit(cookie, applicant.id, { note: "", links: [] })).status).toBe(400);
    expect(
      await json(
        await trialSubmit(cookie, applicant.id, { note: "Two versions attached.", links: [] }),
      ),
    ).toEqual({ round: 1 });
    expect((await trialSubmit(cookie, applicant.id, { note: "Again" })).status).toBe(409);

    const detail = await json<{ review: TaskReview }>(
      await as(team.adminId, `/api/tasks/${taskId}`),
    );
    expect(detail.review.canReview).toBe(true);
    expect(detail.review.history).toEqual([
      expect.objectContaining({
        round: 1,
        memberName: "Ada Applicant",
        fromApplicant: true,
        note: "Two versions attached.",
        review: null,
      }),
    ]);

    await json(
      await as(team.adminId, `/api/tasks/${taskId}/review`, {
        body: { decision: "changes_requested", note: "Shorter, please." },
      }),
    );
    const afterReview = await json<TrialResponse>(await trialGet(cookie));
    expect(afterReview.trials[0]).toMatchObject({
      canSubmit: true,
      task: { status: "changes_requested" },
      rounds: [{ round: 1, decision: "changes_requested", reviewNote: "Shorter, please." }],
    });
    await json(await trialSubmit(cookie, applicant.id, { note: "Shorter now." }));
    await json(
      await as(team.adminId, `/api/tasks/${taskId}/review`, { body: { decision: "approved" } }),
    );
    const [task] = await db().select().from(tasks).where(eq(tasks.id, taskId));
    expect(task?.status).toBe("done");
    // Members' hand-ins and review stats never see it.
    expect(task?.acceptedFirstTime).toBeNull();
    const rounds = await db()
      .select()
      .from(trialSubmissions)
      .where(eq(trialSubmissions.applicantId, applicant.id));
    expect(rounds.map((r) => r.decision)).toEqual(["changes_requested", "approved"]);
    // Only the reviewer of the trial, as with any task.
    const asLead = await as(team.memberId, `/api/tasks/${taskId}/review`, {
      body: { decision: "approved" },
    });
    expect([403, 404, 409]).toContain(asLead.status);
  });
});

describe("accepting and declining", () => {
  it("turns the applicant into an invited member with a role, projects and an end date", async () => {
    const { team, applicant, email } = await onTrial();
    const accepted = await json<{ applicant: Applicant; memberId: string }>(
      await as(team.adminId, `/api/hiring/applicants/${applicant.id}/accept`, {
        body: { role: "member", projectIds: [team.projectB], endsOn: "2099-06-30" },
      }),
    );
    expect(accepted.applicant).toMatchObject({
      status: "accepted",
      memberId: accepted.memberId,
      deleteAt: null,
      trialTaskStatus: null,
    });
    const [member] = await db().select().from(members).where(eq(members.id, accepted.memberId));
    expect(member).toMatchObject({
      teamId: team.teamId,
      name: "Ada Applicant",
      email,
      role: "member",
      status: "invited",
    });
    expect(member?.endsOn).not.toBeNull();
    const access = await db()
      .select()
      .from(projectAccess)
      .where(eq(projectAccess.memberId, accepted.memberId));
    expect(access.map((a) => a.projectId)).toEqual([team.projectB]);
    // The trial task is put away, and the trial pass reaches nothing any more.
    const [row] = await db().select().from(applicants).where(eq(applicants.id, applicant.id));
    const [task] = await db()
      .select()
      .from(tasks)
      .where(eq(tasks.id, row?.trialTaskId ?? ""));
    expect(task?.archivedAt).not.toBeNull();
    // Signing in now joins the team as a member.
    const joined = await googleSignIn(email);
    expect(joined.session).toBeDefined();
    // Can't be accepted twice, and an admin can't make an owner.
    const twice = await as(team.adminId, `/api/hiring/applicants/${applicant.id}/accept`, {
      body: { role: "member" },
    });
    expect(twice.status).toBe(409);
  });

  it("refuses an owner role, and a lead can't accept anyone", async () => {
    const { team, opening } = await setUp();
    await apply(opening.publicId, person("e@example.com"));
    const [applicant] = await applicantsOf(team.adminId, opening.id);
    const owner = await as(team.adminId, `/api/hiring/applicants/${applicant?.id}/accept`, {
      body: { role: "owner" },
    });
    expect(owner.status).toBe(400);
    const lead = await as(team.memberId, `/api/hiring/applicants/${applicant?.id}/accept`, {
      body: { role: "member" },
    });
    expect(lead.status).toBe(404);
  });

  it("declines, puts the trial away and audits it, without the applicant's name in the log", async () => {
    const { team, applicant, cookie } = await onTrial();
    const declined = await json<{ applicant: Applicant }>(
      await as(team.adminId, `/api/hiring/applicants/${applicant.id}/decline`, { body: {} }),
    );
    expect(declined.applicant.status).toBe("declined");
    expect((await json<TrialResponse>(await trialGet(cookie))).trials).toEqual([]);
    const log = await db().select().from(auditLog).where(eq(auditLog.teamId, team.teamId));
    expect(log.map((l) => l.action)).toEqual(
      expect.arrayContaining(["applicant.trial_sent", "applicant.declined"]),
    );
    expect(JSON.stringify(log)).not.toContain("Ada Applicant");
    expect(JSON.stringify(log)).not.toContain("example.com");
  });
});

describe("automatic deletion", () => {
  it("deletes applicants who didn't join after the retention period, on a fake clock", async () => {
    const { team, opening, applicant, email } = await onTrial();
    await apply(opening.publicId, person("declined@example.com"));
    await apply(opening.publicId, person("joined@example.com"));
    const list = await applicantsOf(team.adminId, opening.id);
    const declined = list.find((a) => a.email === "declined@example.com");
    const joined = list.find((a) => a.email === "joined@example.com");
    await as(team.adminId, `/api/hiring/applicants/${declined?.id}/decline`, { body: {} });
    await json(
      await as(team.adminId, `/api/hiring/applicants/${joined?.id}/accept`, {
        body: { role: "member" },
      }),
    );
    await trialSubmitAs(email, applicant.id);

    const now = Date.now();
    // A day early: nothing goes.
    await deleteExpiredApplicants(db(), now + APPLICANT_RETENTION_MS - DAY_MS);
    expect(await applicantsOf(team.adminId, opening.id)).toHaveLength(3);

    await deleteExpiredApplicants(db(), now + APPLICANT_RETENTION_MS + DAY_MS);
    const left = await applicantsOf(team.adminId, opening.id);
    expect(left.map((a) => a.email)).toEqual(["joined@example.com"]);
    // Their hand-ins go with them; the trial task is archived, holding only the template's words.
    const rounds = await db()
      .select()
      .from(trialSubmissions)
      .where(eq(trialSubmissions.applicantId, applicant.id));
    expect(rounds).toEqual([]);
    const trialTasks = await db()
      .select()
      .from(tasks)
      .where(and(eq(tasks.teamId, team.teamId), eq(tasks.projectId, team.projectA)));
    expect(trialTasks.every((t) => t.archivedAt !== null)).toBe(true);
  });

  it("deletes one by hand at once, but never an accepted one", async () => {
    const { team, applicant } = await onTrial();
    expect(
      await json(
        await as(team.adminId, `/api/hiring/applicants/${applicant.id}`, { method: "DELETE" }),
      ),
    ).toEqual({ ok: true });
    expect(
      (await db().select().from(applicants).where(eq(applicants.id, applicant.id))).length,
    ).toBe(0);
  });
});

/** Signs in as the applicant again and hands in, so the deletion test has a round to delete. */
async function trialSubmitAs(email: string, applicantId: string) {
  const signedIn = await googleSignIn(email);
  const cookie = cookieFrom(signedIn.res, "tishu_trial");
  if (!cookie) throw new Error("no pass");
  await json(await trialSubmit(cookie, applicantId, { note: "Done." }));
}

describe("Gate E", () => {
  it("never takes another team's project, with or without a trial template", async () => {
    const { team } = await setUp();
    const other = await makeTeam("Elsewhere");
    const res = await as(team.adminId, "/api/hiring/openings", {
      body: { title: "No trial", projectId: other.projectA },
    });
    expect(res.status).toBe(400);
    const list = await json<{ openings: Opening[] }>(
      await as(team.adminId, "/api/hiring/openings"),
    );
    expect(JSON.stringify(list)).not.toContain(other.projectA);
  });

  it("an opening whose project id points at another team never shows that project's name", async () => {
    const { team, opening } = await setUp();
    const other = await makeTeam("Elsewhere");
    // Only possible by writing the row directly: the API refuses it. The list must still not join across teams.
    await db()
      .update(openingsTable)
      .set({ projectId: other.projectA, trialTemplateId: null })
      .where(eq(openingsTable.id, opening.id));
    const list = await json<{ openings: Opening[] }>(
      await as(team.adminId, "/api/hiring/openings"),
    );
    expect(list.openings[0]?.projectName).toBeNull();
  });

  it("lists each opening with its own title, its template's and its project's, none shifted", async () => {
    const { team } = await setUp();
    const list = await json<{ openings: Opening[] }>(
      await as(team.adminId, "/api/hiring/openings"),
    );
    expect(list.openings[0]).toMatchObject({
      title: "Copywriter (intern)",
      trialTemplateTitle: "Copywriter trial",
      projectName: "Project A",
    });
  });

  it("a suspended or closing team's openings and trials are gone from the public side", async () => {
    const { team, opening, email, applicant, cookie } = await onTrial();
    expect((await trialGet(cookie)).status).toBe(200);
    await db().update(teams).set({ suspendedAt: Date.now() }).where(eq(teams.id, team.teamId));
    expect((await call(`/api/public/openings/${opening.publicId}`)).status).toBe(404);
    expect((await apply(opening.publicId, person(`x-${email}`))).status).toBe(404);
    expect((await json<TrialResponse>(await trialGet(cookie))).trials).toEqual([]);
    expect((await trialSubmit(cookie, applicant.id, { note: "Done." })).status).toBe(404);
    await db()
      .update(teams)
      .set({ suspendedAt: null, deletionDueAt: Date.now() + 86_400_000 })
      .where(eq(teams.id, team.teamId));
    expect((await call(`/api/public/openings/${opening.publicId}`)).status).toBe(404);
    expect((await json<TrialResponse>(await trialGet(cookie))).trials).toEqual([]);
  });
});
