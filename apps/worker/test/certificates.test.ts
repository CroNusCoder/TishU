import {
  type CertificateDetailResponse,
  type CertificateFactsResponse,
  type CertificatesResponse,
  DEFAULT_CERTIFICATE_SETTINGS,
  type PortfolioSettings,
  type PublicPortfolioResponse,
  type VerifyResponse,
  zonedDay,
} from "@tishu/shared";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { certificates, members, tasks } from "../src/db/schema";
import { newPublicId } from "../src/routes/certificates";
import { as, call, db, errorBody, fetchWorker, makeTeam } from "./helpers";

/** Step 2.11: certificates and letters from approved work, their verify pages, and portfolios. */

type Team = Awaited<ReturnType<typeof makeTeam>>;

beforeEach(async () => {
  await db().run("DELETE FROM teams");
});

const TZ = "Asia/Kolkata";
const today = () => zonedDay(Date.now(), TZ);

/** A task for the intern that goes through the real review loop, approved on the first round or after changes. */
async function reviewedTask(team: Team, title: string, firstTime: boolean, skills: string[] = []) {
  const made = await as(team.adminId, "/api/tasks", {
    body: {
      projectId: team.projectA,
      title,
      assigneeId: team.internId,
      skills: skills.map((name) => ({ name })),
    },
  });
  expect(made.status).toBe(201);
  const { id } = (await made.json()) as { id: string };
  const submit = () => as(team.internId, `/api/tasks/${id}/submit`, { body: { note: "Done" } });
  expect((await submit()).status).toBe(200);
  if (!firstTime) {
    const changes = await as(team.adminId, `/api/tasks/${id}/review`, {
      body: { decision: "changes_requested", note: "One more pass" },
    });
    expect(changes.status).toBe(200);
    expect(
      (await as(team.internId, `/api/tasks/${id}`, { method: "PATCH", body: { status: "doing" } }))
        .status,
    ).toBe(200);
    expect((await submit()).status).toBe(200);
  }
  const approved = await as(team.adminId, `/api/tasks/${id}/review`, {
    body: { decision: "approved" },
  });
  expect(approved.status).toBe(200);
  return id;
}

const facts = async (who: string, memberId: string, query = "") => {
  const res = await as(who, `/api/certificates/facts?memberId=${memberId}${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as CertificateFactsResponse;
};

async function issue(team: Team, body: Record<string, unknown> = {}, who = team.adminId) {
  return as(who, "/api/certificates", {
    body: {
      memberId: team.internId,
      kind: "certificate",
      roleTitle: "Design intern",
      fromDay: today(),
      toDay: today(),
      summaryMd: "Built the **onboarding** screens.",
      taskIds: [],
      ...body,
    },
  });
}

async function issued(team: Team, body: Record<string, unknown> = {}) {
  const res = await issue(team, body);
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; publicId: string };
}

const verify = (publicId: string) => call(`/api/public/verify/${publicId}`);
const portfolioPage = (handle: string) => call(`/api/public/portfolio/${handle}`);

const setPortfolio = (who: string, body: Record<string, unknown>) =>
  as(who, "/api/portfolio", { method: "PUT", body: { on: true, indexable: false, ...body } });

describe("facts from real work", () => {
  it("count approved tasks, first-time approvals and top skills from the review loop", async () => {
    const team = await makeTeam();
    const a = await reviewedTask(team, "Arrays set", true, ["Python", "Problem setting"]);
    await reviewedTask(team, "Strings set", false, ["Python"]);
    await reviewedTask(team, "Graphs set", true, ["Python", "Graphs"]);
    // Not finished, archived, or someone else's: none of these count.
    await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Open", assigneeId: team.internId },
    });
    const archived = await reviewedTask(team, "Archived set", true);
    await db().update(tasks).set({ archivedAt: Date.now() }).where(eq(tasks.id, archived));

    const body = await facts(team.adminId, team.internId);
    expect(body.member.name).toBe("Intern");
    expect(body.toDay).toBe(today());
    expect(body.facts).toEqual({
      tasksApproved: 3,
      firstTime: 2,
      topSkills: ["Python", "Graphs", "Problem setting"],
      taskTitles: [],
    });
    expect(body.candidates.map((c) => c.title).sort()).toEqual([
      "Arrays set",
      "Graphs set",
      "Strings set",
    ]);
    expect(body.candidates.some((c) => c.taskId === a)).toBe(true);
  });

  it("count only work finished between the chosen days", async () => {
    const team = await makeTeam();
    const old = await reviewedTask(team, "Last year", true);
    await reviewedTask(team, "This week", true);
    await db()
      .update(tasks)
      .set({ doneAt: Date.now() - 400 * 86_400_000 })
      .where(eq(tasks.id, old));
    const now = await facts(team.adminId, team.internId, `&fromDay=${today()}&toDay=${today()}`);
    expect(now.facts.tasksApproved).toBe(1);
    expect(now.candidates.map((c) => c.title)).toEqual(["This week"]);
  });

  it("are for owners and admins only, and only for this team's people", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const admin = await team.addMember("Asha", "admin");
    const guest = await team.addMember("Guest", "guest");
    expect((await as(admin, `/api/certificates/facts?memberId=${team.internId}`)).status).toBe(200);
    for (const who of [team.memberId, team.internId]) {
      const res = await as(who, `/api/certificates/facts?memberId=${team.internId}`);
      expect(res.status).toBe(404);
    }
    expect((await as(team.adminId, `/api/certificates/facts?memberId=${guest}`)).status).toBe(404);
    expect(
      (await as(other.adminId, `/api/certificates/facts?memberId=${team.internId}`)).status,
    ).toBe(404);
  });
});

describe("issuing", () => {
  it("stores the facts it worked out and the chosen task titles, never what the request claims", async () => {
    const team = await makeTeam();
    const a = await reviewedTask(team, "Arrays set", true, ["Python"]);
    const b = await reviewedTask(team, "Strings set", false);
    const { id, publicId } = await issued(team, { taskIds: [b, a] });
    expect(publicId).toMatch(/^[A-Za-z0-9_-]{22}$/);

    const res = await as(team.adminId, `/api/certificates/${id}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as CertificateDetailResponse;
    expect(body.certificate).toMatchObject({
      kind: "certificate",
      member: { id: team.internId, name: "Intern" },
      roleTitle: "Design intern",
      summaryMd: "Built the **onboarding** screens.",
      facts: {
        tasksApproved: 2,
        firstTime: 1,
        topSkills: ["Python"],
        taskTitles: ["Strings set", "Arrays set"],
      },
      issuedBy: "Admin",
      revokedAt: null,
    });
    expect(body.team.name).toBe("Team");
    expect(body.settings).toEqual(DEFAULT_CERTIFICATE_SETTINGS);
    // A request can't set the facts itself.
    expect((await issue(team, { facts: { tasksApproved: 99 } })).status).toBe(400);
  });

  it("refuses tasks that aren't this person's approved work in those days", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const theirs = await reviewedTask(other, "Elsewhere", true);
    const made = await as(team.adminId, "/api/tasks", {
      body: { projectId: team.projectA, title: "Not done", assigneeId: team.internId },
    });
    const open = ((await made.json()) as { id: string }).id;
    for (const taskId of [theirs, open]) {
      const res = await issue(team, { taskIds: [taskId] });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject(errorBody("bad_tasks"));
    }
    expect(await db().select().from(certificates)).toHaveLength(0);
  });

  it("is for owners and admins; nobody in another team can issue to this one", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    expect((await issue(team, {}, team.memberId)).status).toBe(404);
    expect((await issue(team, {}, team.internId)).status).toBe(404);
    expect((await issue(team, {}, other.adminId)).status).toBe(404);
    expect(await db().select().from(certificates)).toHaveLength(0);
  });

  it("makes a letter too, and checks the days", async () => {
    const team = await makeTeam();
    expect((await issue(team, { kind: "letter" })).status).toBe(201);
    expect((await issue(team, { fromDay: "2026-12-02", toDay: "2026-12-01" })).status).toBe(400);
  });
});

describe("who sees certificates", () => {
  it("shows a person their own and owners and admins everyone's; anyone else gets 404", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    const { id } = await issued(team);
    const asha = await team.addMember("Asha", "member");
    await issued(team, { memberId: asha });

    const list = async (who: string) =>
      ((await (await as(who, "/api/certificates")).json()) as CertificatesResponse).certificates;
    expect(await list(team.adminId)).toHaveLength(2);
    expect((await list(team.internId)).map((c) => c.member.name)).toEqual(["Intern"]);
    expect(await list(team.memberId)).toHaveLength(0);
    expect(await list(other.adminId)).toHaveLength(0);

    expect((await as(team.internId, `/api/certificates/${id}`)).status).toBe(200);
    expect((await as(asha, `/api/certificates/${id}`)).status).toBe(404);
    expect((await as(team.memberId, `/api/certificates/${id}`)).status).toBe(404);
    expect((await as(other.adminId, `/api/certificates/${id}`)).status).toBe(404);
  });
});

describe("the verify page", () => {
  it("shows who, what and when, and nothing else", async () => {
    const team = await makeTeam();
    await db()
      .update(members)
      .set({ email: "intern@example.com" })
      .where(eq(members.id, team.internId));
    const { publicId } = await issued(team, { roleTitle: "Design intern" });
    const res = await verify(publicId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as VerifyResponse;
    expect(Object.keys(body).sort()).toEqual(
      [
        "fromDay",
        "issuedAt",
        "issuedDay",
        "kind",
        "name",
        "roleTitle",
        "status",
        "team",
        "toDay",
      ].sort(),
    );
    expect(body).toMatchObject({ team: "Team", name: "Intern", status: "valid" });
    expect(JSON.stringify(body)).not.toContain("@");
  });

  it("gives the issue day in the team's timezone, not in UTC (Gate C)", async () => {
    const team = await makeTeam();
    const { id, publicId } = await issued(team);
    // 00:30 on 5 March in Kolkata is still 4 March in UTC.
    const justAfterMidnight = Date.UTC(2027, 2, 4, 19, 0);
    await db()
      .update(certificates)
      .set({ issuedAt: justAfterMidnight })
      .where(eq(certificates.id, id));
    expect(((await (await verify(publicId)).json()) as VerifyResponse).issuedDay).toBe(
      "2027-03-05",
    );
    const detail = await as(team.adminId, `/api/certificates/${id}`);
    const { certificate } = (await detail.json()) as CertificateDetailResponse;
    expect(certificate.issuedDay).toBe("2027-03-05");
  });

  it("answers 404 for a guessed, altered or internal id", async () => {
    const team = await makeTeam();
    const { id, publicId } = await issued(team);
    const altered = `${publicId.slice(0, -1)}${publicId.endsWith("A") ? "B" : "A"}`;
    for (const wrong of [newPublicId(), altered, id, `${publicId}x`, "nope"]) {
      const res = await verify(wrong);
      expect(res.status).toBe(404);
    }
  });

  it("says revoked once revoked, and revoking is for owners and admins", async () => {
    const team = await makeTeam();
    const { id, publicId } = await issued(team);
    expect((await as(team.internId, `/api/certificates/${id}/revoke`, { body: {} })).status).toBe(
      404,
    );
    expect((await as(team.adminId, `/api/certificates/${id}/revoke`, { body: {} })).status).toBe(
      200,
    );
    expect(((await (await verify(publicId)).json()) as VerifyResponse).status).toBe("revoked");
    // A second revoke keeps the first date.
    const [first] = await db().select().from(certificates);
    await as(team.adminId, `/api/certificates/${id}/revoke`, { body: {} });
    const [second] = await db().select().from(certificates);
    expect(second?.revokedAt).toBe(first?.revokedAt);
  });

  it("is rate limited", async () => {
    const team = await makeTeam();
    const { publicId } = await issued(team);
    const headers = { "cf-connecting-ip": "2001:db8::1:1" };
    let limited = false;
    for (let i = 0; i < 200 && !limited; i += 1) {
      const res = await fetchWorker(`https://tishu.test/api/public/verify/${publicId}`, {
        headers,
      });
      limited = res.status === 429;
    }
    expect(limited).toBe(true);
  });
});

describe("portfolios", () => {
  it("are off until their owner turns them on, and 404 once turned off", async () => {
    const team = await makeTeam();
    await issued(team);
    const mine = await as(team.internId, "/api/portfolio");
    expect((await mine.json()) as PortfolioSettings).toEqual({
      on: false,
      handle: null,
      indexable: false,
    });
    expect((await portfolioPage("intern-rao")).status).toBe(404);

    expect((await setPortfolio(team.internId, { handle: "Intern-Rao" })).status).toBe(200);
    const page = await portfolioPage("intern-rao");
    expect(page.status).toBe(200);
    const body = (await page.json()) as PublicPortfolioResponse;
    expect(body).toMatchObject({ name: "Intern", team: "Team", indexable: false });
    expect(body.items).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("@");

    expect((await setPortfolio(team.internId, { handle: "intern-rao", on: false })).status).toBe(
      200,
    );
    expect((await portfolioPage("intern-rao")).status).toBe(404);
  });

  it("drop revoked and hidden certificates and hidden task titles", async () => {
    const team = await makeTeam();
    const a = await reviewedTask(team, "Arrays set", true);
    const b = await reviewedTask(team, "Strings set", true);
    const kept = await issued(team, { taskIds: [a, b] });
    const revoked = await issued(team);
    const hidden = await issued(team);
    await setPortfolio(team.internId, { handle: "intern" });
    await as(team.adminId, `/api/certificates/${revoked.id}/revoke`, { body: {} });
    const hide = await as(team.adminId, `/api/certificates/${hidden.id}`, {
      method: "PATCH",
      body: { hidden: true },
    });
    expect(hide.status).toBe(200);
    const drop = await as(team.adminId, `/api/certificates/${kept.id}`, {
      method: "PATCH",
      body: { taskTitles: ["Strings set"] },
    });
    expect(drop.status).toBe(200);
    // Titles can only be taken away.
    const add = await as(team.adminId, `/api/certificates/${kept.id}`, {
      method: "PATCH",
      body: { taskTitles: ["Strings set", "Made up"] },
    });
    expect(add.status).toBe(400);
    // Only owners and admins hide things.
    const memberHide = await as(team.internId, `/api/certificates/${kept.id}`, {
      method: "PATCH",
      body: { hidden: true },
    });
    expect(memberHide.status).toBe(404);

    const body = (await (await portfolioPage("intern")).json()) as PublicPortfolioResponse;
    expect(body.items.map((i) => i.publicId)).toEqual([kept.publicId]);
    expect(body.items[0]?.taskTitles).toEqual(["Strings set"]);
    // A hidden certificate still verifies.
    expect((await verify(hidden.publicId)).status).toBe(200);
  });

  it("keep handles unique, and close when the person's access is revoked", async () => {
    const team = await makeTeam();
    const other = await makeTeam("Other");
    expect((await setPortfolio(team.internId, { handle: "taken" })).status).toBe(200);
    const clash = await setPortfolio(other.internId, { handle: "taken" });
    expect(clash.status).toBe(409);
    expect(await clash.json()).toMatchObject(errorBody("handle_taken"));
    expect((await setPortfolio(team.internId, { handle: "a" })).status).toBe(400);

    await db().update(members).set({ status: "revoked" }).where(eq(members.id, team.internId));
    expect((await portfolioPage("taken")).status).toBe(404);
  });

  it("are kept out of search unless their owner allows it, and verify pages always are", async () => {
    const team = await makeTeam();
    const { publicId } = await issued(team);
    await setPortfolio(team.internId, { handle: "intern" });
    const page = (path: string) => call(path);
    expect((await page(`/verify/${publicId}`)).headers.get("x-robots-tag")).toBe("noindex");
    expect((await page("/p/intern")).headers.get("x-robots-tag")).toBe("noindex");
    expect((await page("/p/nobody")).headers.get("x-robots-tag")).toBe("noindex");
    await setPortfolio(team.internId, { handle: "intern", indexable: true });
    expect((await page("/p/intern")).headers.get("x-robots-tag")).toBeNull();
    expect((await page("/")).headers.get("x-robots-tag")).toBeNull();
  });
});

describe("certificate words", () => {
  it("are saved by owners and admins and shown on every certificate", async () => {
    const team = await makeTeam();
    const words = {
      signatoryName: "Partha S",
      signatoryTitle: "Founder",
      certificateText: "{name} did good work.",
      letterText: "To whom it may concern, {name} was {role}.",
    };
    expect(
      (await as(team.internId, "/api/certificates/settings", { method: "PUT", body: words }))
        .status,
    ).toBe(404);
    expect(
      (await as(team.adminId, "/api/certificates/settings", { method: "PUT", body: words })).status,
    ).toBe(200);
    expect(await (await as(team.adminId, "/api/certificates/settings")).json()).toEqual(words);
    const { id } = await issued(team);
    const detail = (await (
      await as(team.internId, `/api/certificates/${id}`)
    ).json()) as CertificateDetailResponse;
    expect(detail.settings).toEqual(words);
  });
});
