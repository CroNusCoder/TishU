import { env } from "cloudflare:workers";
import { INVITE_RESEND_GAP_MS, istDateTime, type MemberResponse } from "@tishu/shared";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCron } from "../src/cron";
import { emailLog, emailSuppressions, members, notifications, teams } from "../src/db/schema";
import { emailConfig } from "../src/email/config";
import { emailReview } from "../src/email/review";
import { addressHash, mailerFor, sendEmail } from "../src/email/send";
import { signWebhook } from "../src/email/webhook";
import { compileWeeklyReview } from "../src/lib/weekly-review";
import type { Runtime } from "../src/notify";
import { as, call, db, errorBody, fetchWorker, makeTeam } from "./helpers";

// Step 5.02. The email service is Resend at a stand-in address (vitest.config.ts); every call to it is mocked here.

type Sent = { url: string; headers: Headers; body: Record<string, unknown> };

function mockEmail(status = 200) {
  const sent: Sent[] = [];
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith("https://resend.test/")) throw new Error(`Unexpected fetch to ${url}`);
    sent.push({
      url,
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return status === 200
      ? Response.json({ id: `re_${ulid()}` })
      : new Response("refused", { status });
  });
  return { sent, spy };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const logFor = (memberId: string) =>
  db().select().from(emailLog).where(eq(emailLog.memberId, memberId));

const addPerson = async (adminId: string, email: string, name = "New person") => {
  const res = await as(adminId, "/api/members", { body: { name, email, role: "member" } });
  expect(res.status).toBe(201);
  return (await res.json()) as MemberResponse;
};

describe("configuration", () => {
  const full = {
    EMAIL_PROVIDER: "resend",
    EMAIL_API_KEY: "re_x",
    EMAIL_FROM: "TishU <hi@example.com>",
    APP_ORIGIN: "https://app.example.com/",
  };

  it("is off unless every piece is set", () => {
    expect(emailConfig(full)).toMatchObject({
      apiUrl: "https://api.resend.com",
      appOrigin: "https://app.example.com",
      dailyLimit: 100,
      teamDailyLimit: 200,
    });
    expect(emailConfig({ ...full, EMAIL_PROVIDER: "" })).toBeNull();
    expect(emailConfig({ ...full, EMAIL_API_KEY: " " })).toBeNull();
    expect(emailConfig({ ...full, EMAIL_FROM: "" })).toBeNull();
    expect(emailConfig({ ...full, APP_ORIGIN: "" })).toBeNull();
  });

  it("refuses a plain-http app address, except on this machine, and a sender with a line break", () => {
    expect(emailConfig({ ...full, APP_ORIGIN: "http://app.example.com" })).toBeNull();
    expect(emailConfig({ ...full, APP_ORIGIN: "http://localhost:5173" })?.appOrigin).toBe(
      "http://localhost:5173",
    );
    expect(emailConfig({ ...full, EMAIL_FROM: "a@b.com\r\nBcc: x@y.com" })).toBeNull();
  });

  it("reads the limits, and keeps the defaults for nonsense", () => {
    expect(
      emailConfig({ ...full, EMAIL_DAILY_LIMIT: "3000", EMAIL_TEAM_DAILY_LIMIT: "50" }),
    ).toMatchObject({ dailyLimit: 3000, teamDailyLimit: 50 });
    expect(emailConfig({ ...full, EMAIL_DAILY_LIMIT: "-1" })?.dailyLimit).toBe(100);
  });
});

describe("the invite email", () => {
  it("goes when someone is added, with the app link and the Google address to use", async () => {
    const { sent } = mockEmail();
    const team = await makeTeam("Kovaan");
    const added = await addPerson(team.adminId, "Asha.New@Example.com");
    expect(added.emailed).toBe(true);
    expect(sent).toHaveLength(1);
    const [email] = sent;
    expect(email?.url).toBe("https://resend.test/emails");
    expect(email?.headers.get("authorization")).toBe("Bearer re_test_not_real");
    expect(email?.body).toMatchObject({
      from: "TishU <hello@tishu.test>",
      to: ["asha.new@example.com"],
      subject: "You're invited to Kovaan on TishU",
    });
    expect(email?.body.text).toContain("Sign in with Google as asha.new@example.com");
    expect(email?.body.text).toContain("https://app.tishu.test/signin");
    expect(email?.body.html).toContain('<a href="https://app.tishu.test/signin">');
    // Invites are how someone joins, so they carry no unsubscribe.
    expect(email?.body.headers).toEqual({});

    const rows = await logFor(added.member.id);
    expect(rows).toEqual([
      expect.objectContaining({
        kind: "invite",
        status: "sent",
        teamId: team.teamId,
        unsubHash: null,
        toHash: await addressHash("asha.new@example.com"),
      }),
    ]);
    // The log keeps only a hash of the address.
    expect(JSON.stringify(rows)).not.toContain("example.com");
  });

  it("escapes the team name in the HTML", async () => {
    const { sent } = mockEmail();
    const team = await makeTeam("<b>Bold</b> & Co");
    await addPerson(team.adminId, `escape-${ulid()}@example.com`);
    expect(sent[0]?.body.html).toContain("&lt;b&gt;Bold&lt;/b&gt; &amp; Co");
    expect(sent[0]?.body.html).not.toContain("<b>Bold</b>");
  });

  it("never fails adding someone: a refused send is logged and the copyable invite still works", async () => {
    mockEmail(500);
    const team = await makeTeam();
    const added = await addPerson(team.adminId, `refused-${ulid()}@example.com`);
    expect(added.emailed).toBe(false);
    expect(added.member.status).toBe("invited");
    expect((await logFor(added.member.id))[0]?.status).toBe("failed");
  });

  it("can be sent again to someone who hasn't signed in, but not within 10 minutes", async () => {
    const { sent } = mockEmail();
    const team = await makeTeam();
    const added = await addPerson(team.adminId, `again-${ulid()}@example.com`);
    const resend = () =>
      as(team.adminId, `/api/members/${added.member.id}/invite`, { method: "POST", body: {} });

    const soon = await resend();
    expect(soon.status).toBe(429);
    expect(await soon.json()).toEqual(errorBody("invite_too_soon"));

    await db()
      .update(emailLog)
      .set({ createdAt: Date.now() - INVITE_RESEND_GAP_MS - 1000 })
      .where(eq(emailLog.memberId, added.member.id));
    const later = await resend();
    expect(later.status).toBe(200);
    expect(await later.json()).toEqual({ ok: true });
    expect(sent).toHaveLength(2);
  });

  it("isn't sent to someone already in, to another team's member, or by someone who can't manage members", async () => {
    mockEmail();
    const team = await makeTeam();
    const other = await makeTeam();
    const invite = (who: string, target: string) =>
      as(who, `/api/members/${target}/invite`, { method: "POST", body: {} });

    const active = await invite(team.adminId, team.internId);
    expect(active.status).toBe(409);
    expect(await active.json()).toEqual(errorBody("not_invited"));

    const outsider = await other.addMember("Theirs", "member", "invited", null, "t@example.com");
    expect((await invite(team.adminId, outsider)).status).toBe(404);

    const invited = await team.addMember("Waiting", "member", "invited", null, "w@example.com");
    // Someone who can't manage members doesn't learn the route exists.
    expect((await invite(team.internId, invited)).status).toBe(404);

    const noAddress = await team.addMember("No address", "member", "invited");
    const missing = await invite(team.adminId, noAddress);
    expect(missing.status).toBe(409);
    expect(await missing.json()).toEqual(errorBody("no_email"));
  });

  it("says email is on in the members list", async () => {
    const team = await makeTeam();
    const res = await as(team.adminId, "/api/members");
    expect(((await res.json()) as { emailOn: boolean }).emailOn).toBe(true);
  });
});

describe("the daily summary by email", () => {
  const SUMMARY = istDateTime("2026-06-10", "09:00");

  beforeEach(async () => {
    await db().run("DELETE FROM teams");
    await db().run("DELETE FROM cron_runs");
  });

  const runtime = (): Runtime => ({
    db: db(),
    keys: {},
    waitUntil: () => undefined,
    mailer: mailerFor(env) ?? undefined,
  });

  async function teamWithTaskDue() {
    const team = await makeTeam("Summary team");
    await db()
      .update(members)
      .set({ email: "intern@example.com" })
      .where(eq(members.id, team.internId));
    const res = await as(team.adminId, "/api/tasks", {
      body: {
        projectId: team.projectA,
        title: "Draft MCQs",
        assigneeId: team.internId,
        dueAt: istDateTime("2026-06-10", "21:00"),
      },
    });
    expect(res.status).toBe(201);
    return team;
  }

  it("goes only to people who turned it on, with a one-click unsubscribe, and only once", async () => {
    const team = await teamWithTaskDue();
    await db().update(members).set({ notifySummary: false }).where(eq(members.id, team.internId));
    const { sent } = mockEmail();
    await runCron(runtime(), SUMMARY);
    expect(sent).toHaveLength(0);

    await db().update(members).set({ emailSummary: true }).where(eq(members.id, team.internId));
    await db().run("DELETE FROM cron_runs");
    await runCron(runtime(), SUMMARY);
    expect(sent).toHaveLength(1);
    const email = sent[0];
    expect(email?.body.to).toEqual(["intern@example.com"]);
    expect(email?.body.subject).toContain("Due today:");
    expect(email?.body.text).toContain("Draft MCQs (9 PM)");
    const headers = email?.body.headers as Record<string, string>;
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(headers["List-Unsubscribe"]).toMatch(
      /^<https:\/\/app\.tishu\.test\/api\/email\/unsubscribe\/[A-Za-z0-9_-]{43}>$/,
    );
    expect(email?.body.text).toMatch(
      /Stop these emails: https:\/\/app\.tishu\.test\/unsubscribe\//,
    );
    // They turned the notification off, so only the email went.
    const notes = await db()
      .select()
      .from(notifications)
      .where(and(eq(notifications.memberId, team.internId), eq(notifications.kind, "summary")));
    expect(notes).toEqual([]);

    await db().run("DELETE FROM cron_runs");
    await runCron(runtime(), SUMMARY + 60_000);
    expect(sent).toHaveLength(1);
  });

  it("goes beside the notification for someone who wants both", async () => {
    const team = await teamWithTaskDue();
    await db().update(members).set({ emailSummary: true }).where(eq(members.id, team.internId));
    const { sent } = mockEmail();
    await runCron(runtime(), SUMMARY);
    expect(sent).toHaveLength(1);
    const notes = await db()
      .select()
      .from(notifications)
      .where(and(eq(notifications.memberId, team.internId), eq(notifications.kind, "summary")));
    expect(notes).toHaveLength(1);
  });

  it("isn't sent where email is off, and nobody is stuck waiting for it", async () => {
    const team = await teamWithTaskDue();
    await db()
      .update(members)
      .set({ emailSummary: true, notifySummary: false })
      .where(eq(members.id, team.internId));
    const { sent } = mockEmail();
    await runCron({ ...runtime(), mailer: undefined }, SUMMARY);
    expect(sent).toHaveLength(0);
  });
});

describe("unsubscribing", () => {
  async function summaryEmailTo(email: string) {
    const team = await makeTeam();
    const memberId = await team.addMember("Reader", "member", "active", null, email);
    await db().update(members).set({ emailSummary: true }).where(eq(members.id, memberId));
    const { sent } = mockEmail();
    const mailer = mailerFor(env);
    if (!mailer) throw new Error("Email should be on in tests");
    await sendEmail(
      db(),
      mailer.config,
      mailer.sender,
      {
        teamId: team.teamId,
        memberId,
        to: email,
        kind: "summary",
        message: { subject: "Due today:", blocks: ["Draft MCQs"] },
      },
      Date.now(),
    );
    const header = (sent[0]?.body.headers as Record<string, string>)["List-Unsubscribe"] ?? "";
    const token = /unsubscribe\/([A-Za-z0-9_-]+)>/.exec(header)?.[1] ?? "";
    return { memberId, token };
  }

  const wants = async (memberId: string) =>
    (await db().select().from(members).where(eq(members.id, memberId)))[0]?.emailSummary;

  it("says which email the link stops, then stops it in one click from a mail app", async () => {
    const { memberId, token } = await summaryEmailTo(`one-click-${ulid()}@example.com`);
    const info = await call(`/api/email/unsubscribe/${token}`);
    expect(info.status).toBe(200);
    expect(await info.json()).toEqual({ kind: "summary", off: false });

    // RFC 8058: a form body, no Origin, no cookie.
    const res = await fetchWorker(`https://tishu.test/api/email/unsubscribe/${token}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, kind: "summary" });
    expect(await wants(memberId)).toBe(false);
    expect(await (await call(`/api/email/unsubscribe/${token}`)).json()).toEqual({
      kind: "summary",
      off: true,
    });
  });

  it("works from the page too, and a made-up or invite token finds nothing", async () => {
    const { memberId, token } = await summaryEmailTo(`page-${ulid()}@example.com`);
    const res = await call(`/api/email/unsubscribe/${token}`, { method: "POST", body: {} });
    expect(res.status).toBe(200);
    expect(await wants(memberId)).toBe(false);

    expect((await call(`/api/email/unsubscribe/${"A".repeat(43)}`)).status).toBe(404);
    expect((await call("/api/email/unsubscribe/short")).status).toBe(404);
  });

  it("keeps the unsubscribe page out of search", async () => {
    const res = await call(`/unsubscribe/${"A".repeat(43)}`);
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
  });
});

describe("the bounce and complaint webhook", () => {
  async function post(body: object, options: { secret?: string; at?: number } = {}) {
    const raw = JSON.stringify(body);
    const id = `msg_${ulid()}`;
    const timestamp = String(Math.floor((options.at ?? Date.now()) / 1000));
    const signature = await signWebhook(
      options.secret ?? env.EMAIL_WEBHOOK_SECRET,
      id,
      timestamp,
      raw,
    );
    return fetchWorker("https://tishu.test/api/email/webhook", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "svix-id": id,
        "svix-timestamp": timestamp,
        "svix-signature": `v1,${btoa(String.fromCharCode(...signature))}`,
      },
      body: raw,
    });
  }

  async function sentInvite() {
    const { sent } = mockEmail();
    const team = await makeTeam();
    const address = `bounce-${ulid()}@example.com`;
    const added = await addPerson(team.adminId, address);
    const [row] = await logFor(added.member.id);
    vi.restoreAllMocks();
    return { team, address, memberId: added.member.id, providerId: row?.providerId ?? "", sent };
  }

  const suppressed = async (address: string) =>
    (
      await db()
        .select()
        .from(emailSuppressions)
        .where(eq(emailSuppressions.toHash, await addressHash(address)))
    )[0];

  it("refuses an unsigned, wrongly signed or stale request", async () => {
    const event = { type: "email.complained", data: { email_id: "x", to: ["a@example.com"] } };
    const unsigned = await fetchWorker("https://tishu.test/api/email/webhook", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
    });
    expect(unsigned.status).toBe(401);
    expect(await unsigned.json()).toEqual(errorBody("bad_signature"));
    expect((await post(event, { secret: `whsec_${btoa("another secret!!")}` })).status).toBe(401);
    expect((await post(event, { at: Date.now() - 6 * 60_000 })).status).toBe(401);
    expect(await suppressed("a@example.com")).toBeUndefined();
  });

  it("stops all email to an address that bounced for good, and marks the email", async () => {
    const { team, address, memberId, providerId } = await sentInvite();
    const res = await post({
      type: "email.bounced",
      created_at: "2026-12-15T10:00:00.000Z",
      data: { email_id: providerId, to: [address.toUpperCase()], bounce: { type: "Permanent" } },
    });
    expect(res.status).toBe(200);
    expect(await suppressed(address)).toMatchObject({ reason: "bounced" });
    expect((await logFor(memberId))[0]?.status).toBe("bounced");

    // Sending again goes nowhere.
    const { sent } = mockEmail();
    await db()
      .update(emailLog)
      .set({ createdAt: Date.now() - INVITE_RESEND_GAP_MS - 1000 })
      .where(eq(emailLog.memberId, memberId));
    await as(team.adminId, `/api/members/${memberId}/invite`, { method: "POST", body: {} });
    expect(sent).toHaveLength(0);
    expect((await logFor(memberId)).map((row) => row.status).sort()).toEqual([
      "bounced",
      "suppressed",
    ]);
  });

  it("only notes a bounce that may clear, and stops email after a complaint", async () => {
    const soft = await sentInvite();
    expect(
      (
        await post({
          type: "email.bounced",
          data: { email_id: soft.providerId, to: [soft.address], bounce: { type: "Transient" } },
        })
      ).status,
    ).toBe(200);
    expect(await suppressed(soft.address)).toBeUndefined();

    const spam = await sentInvite();
    await post({
      type: "email.complained",
      data: { email_id: spam.providerId, to: [spam.address] },
    });
    expect(await suppressed(spam.address)).toMatchObject({ reason: "complained" });
    expect((await logFor(spam.memberId))[0]?.status).toBe("complained");
  });

  it("acknowledges other events without acting on them", async () => {
    const res = await post({
      type: "email.delivered",
      data: { email_id: "x", to: ["d@example.com"] },
    });
    expect(res.status).toBe(200);
    expect(await suppressed("d@example.com")).toBeUndefined();
  });
});

describe("send limits", () => {
  async function fill(teamId: string | null, n: number) {
    const now = Date.now();
    await db()
      .insert(emailLog)
      .values(
        Array.from({ length: n }, () => ({
          id: ulid(),
          teamId,
          memberId: null,
          toHash: "h",
          kind: "invite" as const,
          status: "sent" as const,
          createdAt: now - 60_000,
        })),
      );
  }

  it("holds back a team's email once it has sent its day's share, and counts only the last day", async () => {
    await db().run("DELETE FROM email_log");
    const team = await makeTeam();
    const mailer = mailerFor({ ...env, EMAIL_TEAM_DAILY_LIMIT: "3", EMAIL_DAILY_LIMIT: "1000" });
    if (!mailer) throw new Error("Email should be on in tests");
    const { sent } = mockEmail();
    const send = () =>
      sendEmail(
        db(),
        mailer.config,
        mailer.sender,
        {
          teamId: team.teamId,
          memberId: null,
          to: "limit@example.com",
          kind: "invite",
          message: { subject: "Hi", blocks: ["Hello"] },
        },
        Date.now(),
      );
    await fill(team.teamId, 2);
    // Old sends don't count.
    await db()
      .insert(emailLog)
      .values({
        id: ulid(),
        teamId: team.teamId,
        memberId: null,
        toHash: "h",
        kind: "invite",
        status: "sent",
        createdAt: Date.now() - 25 * 60 * 60_000,
      });
    expect(await send()).toBe("sent");
    expect(await send()).toBe("limited");
    expect(sent).toHaveLength(1);
  });

  it("holds back everyone's email once the whole app has sent its day's share", async () => {
    await db().run("DELETE FROM email_log");
    const team = await makeTeam();
    const other = await makeTeam();
    await fill(other.teamId, 4);
    const mailer = mailerFor({ ...env, EMAIL_DAILY_LIMIT: "4" });
    if (!mailer) throw new Error("Email should be on in tests");
    const { sent } = mockEmail();
    const status = await sendEmail(
      db(),
      mailer.config,
      mailer.sender,
      {
        teamId: team.teamId,
        memberId: null,
        to: "global@example.com",
        kind: "invite",
        message: { subject: "Hi", blocks: ["Hello"] },
      },
      Date.now(),
    );
    expect(status).toBe("limited");
    expect(sent).toHaveLength(0);
  });
});

describe("the weekly review email", () => {
  const IST = "Asia/Kolkata";
  const COMPILE_AT = istDateTime("2026-12-07", "00:10");

  it("tells the publishers a draft is ready, then the rest of the team once it's out, never with numbers", async () => {
    const team = await makeTeam("Review team");
    await db()
      .update(teams)
      .set({ createdAt: istDateTime("2026-01-01", "00:00") })
      .where(eq(teams.id, team.teamId));
    const guest = await team.addMember("Guest", "guest", "active", null, "guest@example.com");
    for (const [id, email] of [
      [team.adminId, "owner@example.com"],
      [team.internId, "intern@example.com"],
      [team.memberId, "lead@example.com"],
      [guest, "guest@example.com"],
    ] as const) {
      await db().update(members).set({ email }).where(eq(members.id, id));
    }
    // The lead didn't ask for review emails.
    await db().update(members).set({ emailReview: true }).where(eq(members.teamId, team.teamId));
    await db().update(members).set({ emailReview: false }).where(eq(members.id, team.memberId));

    const reviewId = await compileWeeklyReview(
      db(),
      { id: team.teamId, timezone: IST },
      COMPILE_AT,
    );
    if (!reviewId) throw new Error("No review");
    const mailer = mailerFor(env);
    if (!mailer) throw new Error("Email should be on in tests");

    const { sent } = mockEmail();
    await emailReview(
      db(),
      mailer,
      { id: team.teamId, name: "Review team" },
      reviewId,
      "draft",
      Date.now(),
    );
    expect(sent.map((email) => email.body.to)).toEqual([["owner@example.com"]]);
    expect(sent[0]?.body.subject).toBe("Review team: last week's review is ready to check");
    expect(sent[0]?.body.text).toContain(`https://app.tishu.test/review/${reviewId}`);

    const res = await as(team.adminId, `/api/reviews/${reviewId}/publish`, {
      method: "POST",
      body: {},
    });
    expect(res.status).toBe(200);
    // The intern only: the owner saw the draft, the lead turned it off, and a guest can't read reviews.
    expect(sent.slice(1).map((email) => email.body.to)).toEqual([["intern@example.com"]]);
    expect(sent[1]?.body.subject).toBe("Review team: last week's review is out");
    expect(sent[1]?.body.text).not.toMatch(/\d+ (tasks|hand-ins)/);
  });
});
