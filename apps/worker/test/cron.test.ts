import { env } from "cloudflare:workers";
import { istDateTime, zonedDateTime, zonedDay } from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import { ulid } from "ulid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { lastCronRun, runCron, scheduled, teamJobs } from "../src/cron";
import {
  checkins,
  members,
  notifications,
  pushSubscriptions,
  reminders,
  sessions,
  tasks,
  teams,
  unavailableDays,
} from "../src/db/schema";
import type { Runtime } from "../src/notify";
import { toBase64Url } from "../src/push";
import { as, db, makeTeam, signIn } from "./helpers";

type Team = Awaited<ReturnType<typeof makeTeam>>;

// A run looks across every team, and storage is shared within a file, so each test starts empty.
beforeEach(async () => {
  await db().run("DELETE FROM teams");
  await db().run("DELETE FROM cron_runs");
});

// All of these are IST. A fake clock is passed straight to runCron and set for the API calls.
const DAY = "2026-06-10";
const at = (time: string, day = DAY) => istDateTime(day, time);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const runtime = (fetchFn?: Runtime["fetchFn"]): Runtime & { pending: Promise<unknown>[] } => {
  const pending: Promise<unknown>[] = [];
  return {
    db: db(),
    keys: fetchFn
      ? {
          VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY,
          VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY,
          VAPID_SUBJECT: "https://tishu.test",
        }
      : {},
    waitUntil: (work) => pending.push(work),
    ...(fetchFn ? { fetchFn } : {}),
    pending,
  };
};

const setZone = (team: Team, timezone: string) =>
  db().update(teams).set({ timezone }).where(eq(teams.id, team.teamId));

async function withClock<T>(now: number, work: () => Promise<T>) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  try {
    return await work();
  } finally {
    vi.useRealTimers();
  }
}

async function addTask(
  team: Team,
  now: number,
  fields: Record<string, unknown>,
  who = team.adminId,
) {
  return withClock(now, async () => {
    const res = await as(who, "/api/tasks", {
      body: { projectId: team.projectA, title: "Draft MCQs", assigneeId: team.internId, ...fields },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  });
}

const patch = (team: Team, now: number, id: string, body: unknown) =>
  withClock(now, () => as(team.adminId, `/api/tasks/${id}`, { method: "PATCH", body }));

const unsent = async (id: string) => {
  const rows = await db()
    .select()
    .from(reminders)
    .where(and(eq(reminders.taskId, id), isNull(reminders.sentAt)));
  return rows.map((r) => [r.kind, r.memberId, r.fireAt] as const).sort((a, b) => a[2] - b[2]);
};

const inbox = async (memberId: string, kind?: string) => {
  const rows = await db().select().from(notifications).where(eq(notifications.memberId, memberId));
  return rows.filter((n) => !kind || n.kind === kind);
};

async function fakeSubscription(team: Team, memberId: string) {
  const session = await signIn(memberId);
  const pair = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  await db()
    .insert(pushSubscriptions)
    .values({
      id: ulid(),
      teamId: team.teamId,
      memberId,
      sessionId: session.row.id,
      platform: "web",
      endpoint: `https://fcm.googleapis.com/fcm/send/${memberId}`,
      p256dh: toBase64Url(
        new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer),
      ),
      auth: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
      createdAt: Date.now(),
    });
}

describe("saving a task writes its reminders", () => {
  const NOW = at("09:00");

  it("3 hours before by default, and at the deadline", async () => {
    const team = await makeTeam();
    const dueAt = at("21:00");
    const id = await addTask(team, NOW, { dueAt });
    expect(await unsent(id)).toEqual([
      ["due_soon", team.internId, dueAt - 3 * HOUR],
      ["missed", team.internId, dueAt],
    ]);
  });

  it("no assignee or no deadline means no reminders", async () => {
    const team = await makeTeam();
    expect(
      await unsent(await addTask(team, NOW, { assigneeId: null, dueAt: at("21:00") })),
    ).toEqual([]);
    expect(await unsent(await addTask(team, NOW, { dueAt: null }))).toEqual([]);
  });

  it("skips anything already past", async () => {
    const team = await makeTeam();
    const soon = await addTask(team, NOW, { dueAt: NOW + HOUR });
    expect((await unsent(soon)).map((r) => r[0])).toEqual(["missed"]);
    expect(await unsent(await addTask(team, NOW, { dueAt: NOW - HOUR }))).toEqual([]);
  });

  it("honours the new task form's choices", async () => {
    const team = await makeTeam();
    const dueAt = at("21:00");
    const none = await addTask(team, NOW, { dueAt, remindBefore: false, remindAtDeadline: false });
    expect(await unsent(none)).toEqual([]);
    const onlyDeadline = await addTask(team, NOW, { dueAt, remindBefore: false });
    expect((await unsent(onlyDeadline)).map((r) => r[0])).toEqual(["missed"]);
  });

  it("changing the deadline rewrites them", async () => {
    const team = await makeTeam();
    const id = await addTask(team, NOW, { dueAt: at("21:00") });
    const later = at("23:00");
    await patch(team, NOW, id, { dueAt: later });
    expect((await unsent(id)).map((r) => r[2])).toEqual([later - 3 * HOUR, later]);
    await patch(team, NOW, id, { dueAt: null });
    expect(await unsent(id)).toEqual([]);
  });

  it("changing the assignee moves them to the new person", async () => {
    const team = await makeTeam();
    const id = await addTask(team, NOW, { dueAt: at("21:00") });
    await patch(team, NOW, id, { assigneeId: team.adminId });
    expect((await unsent(id)).map((r) => r[1])).toEqual([team.adminId, team.adminId]);
    await patch(team, NOW, id, { assigneeId: null });
    expect(await unsent(id)).toEqual([]);
  });

  it("finishing removes them, and reopening brings them back", async () => {
    const team = await makeTeam();
    const id = await addTask(team, NOW, { dueAt: at("21:00") });
    await patch(team, NOW, id, { status: "done" });
    expect(await unsent(id)).toEqual([]);
    await patch(team, NOW, id, { status: "doing" });
    expect(await unsent(id)).toHaveLength(2);
  });

  it("changing something else leaves them alone, and archiving removes them", async () => {
    const team = await makeTeam();
    const id = await addTask(team, NOW, { dueAt: at("21:00") });
    const before = await db().select().from(reminders).where(eq(reminders.taskId, id));
    await patch(team, NOW, id, { title: "New title" });
    const after = await db().select().from(reminders).where(eq(reminders.taskId, id));
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));

    await withClock(NOW, () => as(team.adminId, `/api/tasks/${id}/archive`, { body: {} }));
    expect(await unsent(id)).toEqual([]);
  });
});

describe("sending reminders", () => {
  const NOW = at("09:00");

  it("a task due in 3 hours 10 minutes reminds within 15 minutes, not before", async () => {
    const team = await makeTeam();
    const dueAt = NOW + 3 * HOUR + 10 * MINUTE;
    await addTask(team, NOW, { dueAt });

    await runCron(runtime(), NOW + 5 * MINUTE);
    expect(await inbox(team.internId, "due_soon")).toEqual([]);

    await runCron(runtime(), NOW + 15 * MINUTE);
    const [note] = await inbox(team.internId, "due_soon");
    expect(note).toMatchObject({ title: "Due soon:", kind: "due_soon" });
    expect(note?.body).toContain("Draft MCQs");
    expect(note?.link).toMatch(/^\/tasks\//);
  });

  it("only sends once, whatever runs after it", async () => {
    const team = await makeTeam();
    await addTask(team, NOW, { dueAt: at("21:00") });
    await runCron(runtime(), at("18:00"));
    await runCron(runtime(), at("18:05"));
    await runCron(runtime(), at("18:10"));
    expect(await inbox(team.internId, "due_soon")).toHaveLength(1);
  });

  it("a missed deadline reaches the assignee and admins, once each", async () => {
    const team = await makeTeam();
    await addTask(team, NOW, { dueAt: at("21:00") });
    const second = await team.addMember("Second", "admin");
    await runCron(runtime(), at("21:01"));
    for (const person of [team.internId, team.adminId, second]) {
      const [note] = await inbox(person, "missed");
      expect(note).toMatchObject({ title: "Missed deadline:", body: "Draft MCQs · Intern" });
    }
    expect(await inbox(team.memberId, "missed")).toEqual([]);
  });

  it("an admin who is the assignee is told once, not twice", async () => {
    const team = await makeTeam();
    await addTask(team, NOW, { dueAt: at("21:00"), assigneeId: team.adminId });
    await runCron(runtime(), at("21:01"));
    expect(await inbox(team.adminId, "missed")).toHaveLength(1);
  });

  it("a finished task sends nothing, even if a row is somehow left behind", async () => {
    const team = await makeTeam();
    const id = await addTask(team, NOW, { dueAt: at("21:00") });
    await db().update(tasks).set({ status: "done" }).where(eq(tasks.id, id));
    await runCron(runtime(), at("21:01"));
    expect(await inbox(team.internId, "due_soon")).toEqual([]);
    expect(await inbox(team.internId, "missed")).toEqual([]);
    expect(await unsent(id)).toEqual([]);
  });

  it("stops at its budget and the next run carries on", async () => {
    const team = await makeTeam();
    const dueAt = at("21:00");
    for (let i = 0; i < 22; i += 1) {
      await db()
        .insert(reminders)
        .values({
          id: ulid(),
          teamId: team.teamId,
          taskId: await addTask(team, NOW, {
            title: `T${i}`,
            dueAt: at("23:00"),
            remindBefore: false,
          }),
          memberId: team.internId,
          kind: "due_soon",
          fireAt: dueAt,
        });
    }
    await runCron(runtime(), at("21:30"));
    expect(await inbox(team.internId, "due_soon")).toHaveLength(15);
    await runCron(runtime(), at("21:35"));
    expect(await inbox(team.internId, "due_soon")).toHaveLength(22);
  });
});

describe("quiet hours: reminders wait until morning, and the inbox still updates", () => {
  const NOW = at("09:00");

  it("a reminder at 11 PM goes to the inbox now, and the push at 7 AM", async () => {
    const team = await makeTeam();
    await fakeSubscription(team, team.internId);
    const dueAt = at("02:00", "2026-06-11");
    // Only the 3-hours-before reminder, so the pushes counted below are this one's.
    await addTask(team, NOW, { dueAt, remindAtDeadline: false });

    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      return { status: 201 };
    };

    let run = runtime(fetchFn);
    await runCron(run, dueAt - 3 * HOUR);
    await Promise.all(run.pending);
    expect(await inbox(team.internId, "due_soon")).toHaveLength(1);
    expect(calls).toEqual([]);

    run = runtime(fetchFn);
    await runCron(run, at("06:55", "2026-06-11"));
    await Promise.all(run.pending);
    expect(calls).toEqual([]);

    run = runtime(fetchFn);
    await runCron(run, at("07:00", "2026-06-11"));
    await Promise.all(run.pending);
    expect(calls).toHaveLength(1);
    // No second inbox row: only the push was held back.
    expect(await inbox(team.internId, "due_soon")).toHaveLength(1);
  });

  it("a deadline missed overnight is pushed in the morning too", async () => {
    const team = await makeTeam();
    await fakeSubscription(team, team.internId);
    const dueAt = at("02:00", "2026-06-11");
    await addTask(team, NOW, { dueAt, remindBefore: false });
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      return { status: 201 };
    };
    let run = runtime(fetchFn);
    await runCron(run, dueAt + 5 * MINUTE);
    await Promise.all(run.pending);
    expect(calls).toEqual([]);
    expect(await inbox(team.internId, "missed")).toHaveLength(1);

    run = runtime(fetchFn);
    await runCron(run, at("07:00", "2026-06-11"));
    await Promise.all(run.pending);
    expect(calls).toHaveLength(1);
  });

  it("a push held until morning is dropped if the task got done overnight", async () => {
    const team = await makeTeam();
    await fakeSubscription(team, team.internId);
    const dueAt = at("02:00", "2026-06-11");
    const id = await addTask(team, NOW, { dueAt });
    const calls: string[] = [];
    const fetchFn = async (url: string) => {
      calls.push(url);
      return { status: 201 };
    };

    await runCron(runtime(fetchFn), dueAt - 3 * HOUR);
    await db().update(tasks).set({ status: "done" }).where(eq(tasks.id, id));
    const run = runtime(fetchFn);
    await runCron(run, at("07:00", "2026-06-11"));
    await Promise.all(run.pending);
    expect(calls).toEqual([]);
  });

  it("a reminder outside quiet hours pushes straight away", async () => {
    const team = await makeTeam();
    await fakeSubscription(team, team.internId);
    await addTask(team, NOW, { dueAt: at("21:00") });
    const calls: string[] = [];
    const run = runtime(async (url) => {
      calls.push(url);
      return { status: 201 };
    });
    await runCron(run, at("18:00"));
    await Promise.all(run.pending);
    expect(calls).toHaveLength(1);
  });
});

describe("the 9 AM summary, at 03:30 UTC", () => {
  const SUMMARY = at("09:00");

  it("is exactly 9 AM IST", () => {
    expect(new Date(SUMMARY).toISOString()).toBe("2026-06-10T03:30:00.000Z");
  });

  it("lists what's due today, and a task due 23:30 IST counts as today", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00"), { title: "Tonight", dueAt: at("21:00") });
    await addTask(team, at("08:00"), { title: "Late", dueAt: at("23:30") });
    await addTask(team, at("08:00"), { title: "Tomorrow", dueAt: at("00:30", "2026-06-11") });
    await runCron(runtime(), SUMMARY);
    const [note] = await inbox(team.internId, "summary");
    expect(note).toMatchObject({ title: "Due today:", kind: "summary" });
    expect(note?.body).toContain("Tonight (9 PM)");
    expect(note?.body).toContain("Late (11:30 PM)");
    expect(note?.body).not.toContain("Tomorrow");
  });

  it("mentions anything overdue", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00", "2026-06-09"), {
      title: "Old",
      dueAt: at("20:00", "2026-06-09"),
    });
    await runCron(runtime(), SUMMARY);
    const [note] = await inbox(team.internId, "summary");
    expect(note).toMatchObject({ title: "Overdue:", body: "1 overdue" });
  });

  it("nobody gets a summary of nothing", async () => {
    const team = await makeTeam();
    await runCron(runtime(), SUMMARY);
    expect(await inbox(team.internId, "summary")).toEqual([]);
  });

  it("sends once a day, not before its time, and not hours late", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00"), { dueAt: at("21:00") });

    await runCron(runtime(), at("08:55"));
    expect(await inbox(team.internId, "summary")).toEqual([]);

    await runCron(runtime(), at("09:00"));
    await runCron(runtime(), at("09:05"));
    expect(await inbox(team.internId, "summary")).toHaveLength(1);

    // Too late the next day, if the cron was down all morning.
    const next = await makeTeam();
    await addTask(next, at("08:00"), { dueAt: at("21:00") });
    await runCron(runtime(), at("12:00"));
    expect(await inbox(next.internId, "summary")).toEqual([]);
  });

  it("a run a little late, after a cron outage, still sends", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00"), { dueAt: at("21:00") });
    await runCron(runtime(), at("11:00"));
    expect(await inbox(team.internId, "summary")).toHaveLength(1);
  });

  it("sends again the next day", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00"), { dueAt: at("21:00", "2026-06-11") });
    await runCron(runtime(), at("09:00"));
    expect(await inbox(team.internId, "summary")).toEqual([]);
    await runCron(runtime(), at("09:00", "2026-06-11"));
    expect(await inbox(team.internId, "summary")).toHaveLength(1);
  });

  it("respects turning it off", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00"), { dueAt: at("21:00") });
    await db().update(members).set({ notifySummary: false }).where(eq(members.id, team.internId));
    await runCron(runtime(), SUMMARY);
    expect(await inbox(team.internId, "summary")).toEqual([]);
  });
});

describe("the 7 PM check-in nudge, at 13:30 UTC", () => {
  const NUDGE = at("19:00");

  it("isn't sent on the team's days off (step 3.05)", async () => {
    // 13 June 2026 is a Saturday.
    const saturday = at("19:00", "2026-06-13");
    const weekend = await makeTeam();
    await runCron(runtime(), saturday);
    expect(await inbox(weekend.internId, "nudge")).toEqual([]);
    // A team that works on Saturdays is asked.
    const sixDays = await makeTeam();
    await db()
      .update(teams)
      .set({ workingDays: [1, 2, 3, 4, 5, 6] })
      .where(eq(teams.id, sixDays.teamId));
    await runCron(runtime(), saturday + 5 * MINUTE);
    expect(await inbox(sixDays.internId, "nudge")).toHaveLength(1);
  });

  it("is exactly 7 PM IST", () => {
    expect(new Date(NUDGE).toISOString()).toBe("2026-06-10T13:30:00.000Z");
  });

  it("reaches the leads and members who haven't posted today, once, and never the owner", async () => {
    const team = await makeTeam();
    await db().insert(checkins).values({
      id: ulid(),
      teamId: team.teamId,
      memberId: team.memberId,
      projectId: team.projectA,
      day: DAY,
      createdAt: NUDGE,
    });
    await runCron(runtime(), NUDGE);
    await runCron(runtime(), NUDGE + 5 * MINUTE);
    expect(await inbox(team.internId, "nudge")).toHaveLength(1);
    // Owners and admins aren't expected to post (step 1.14), so they aren't chased.
    expect(await inbox(team.adminId, "nudge")).toEqual([]);
    expect(await inbox(team.memberId, "nudge")).toEqual([]);
  });

  it("yesterday's check-in doesn't count", async () => {
    const team = await makeTeam();
    await db().insert(checkins).values({
      id: ulid(),
      teamId: team.teamId,
      memberId: team.internId,
      projectId: team.projectA,
      day: "2026-06-09",
      createdAt: NUDGE,
    });
    await runCron(runtime(), NUDGE);
    expect(await inbox(team.internId, "nudge")).toHaveLength(1);
  });

  it("goes by each team's own clock: 13:30 UTC is no team's 7 PM but Kolkata's", async () => {
    // 13:30 UTC is 3:30 AM on June 11 in Kiritimati, and 6:30 AM on June 10 in Los Angeles.
    const ahead = await makeTeam();
    const behind = await makeTeam();
    await setZone(ahead, "Pacific/Kiritimati");
    await setZone(behind, "America/Los_Angeles");
    await runCron(runtime(), NUDGE);
    for (const team of [ahead, behind]) expect(await inbox(team.memberId, "nudge")).toEqual([]);
  });

  it("not before 7 PM, and nobody who's been revoked or hasn't joined", async () => {
    const team = await makeTeam();
    const invited = await team.addMember("Invited", "member", "invited");
    const revoked = await team.addMember("Revoked", "member", "revoked");
    await runCron(runtime(), at("18:55"));
    expect(await inbox(team.internId, "nudge")).toEqual([]);
    await runCron(runtime(), NUDGE);
    expect(await inbox(invited, "nudge")).toEqual([]);
    expect(await inbox(revoked, "nudge")).toEqual([]);
  });
});

describe("once a day", () => {
  it("signs out anyone past their end date, and the team sees it", async () => {
    const team = await makeTeam();
    const leaver = await team.addMember("Leaver", "member", "active", at("08:00"));
    await signIn(leaver);
    await runCron(runtime(), at("12:00"));
    const [row] = await db().select().from(members).where(eq(members.id, leaver));
    expect(row?.status).toBe("ended");
    expect(await db().select().from(sessions).where(eq(sessions.memberId, leaver))).toEqual([]);
  });

  it("only looks once per team day", async () => {
    const team = await makeTeam();
    await runCron(runtime(), at("12:00"));
    const late = await team.addMember("Late", "member", "active", at("12:30"));
    await runCron(runtime(), at("13:00"));
    let [row] = await db().select().from(members).where(eq(members.id, late));
    expect(row?.status).toBe("active");
    await runCron(runtime(), at("00:05", "2026-06-11"));
    [row] = await db().select().from(members).where(eq(members.id, late));
    expect(row?.status).toBe("ended");
  });
});

describe("each team on its own clock (step 2.03)", () => {
  const NY = "America/New_York";
  const ny = (time: string, day = DAY) => zonedDateTime(day, time, NY);

  /** Runs the cron every 5 minutes from `from` to `to`, twice each time, as a retried trigger would. */
  async function runEvery5Minutes(from: number, to: number) {
    for (let now = from; now <= to; now += 5 * MINUTE) {
      await runCron(runtime(), now);
      await runCron(runtime(), now);
    }
  }

  it("Kolkata and New York each get one 9 AM summary and one 7 PM nudge on their own day, and never twice", async () => {
    const kolkata = await makeTeam();
    const newYork = await makeTeam();
    await setZone(newYork, NY);
    await addTask(kolkata, at("00:00"), { title: "Kolkata task", dueAt: at("21:00") });
    await addTask(newYork, at("00:00"), { title: "New York task", dueAt: ny("20:00") });

    // Midnight June 10 in Kolkata is 2:30 PM June 9 in New York; 26 hours later is 4:30 PM June 10 there.
    await runEvery5Minutes(at("00:00"), at("02:00", "2026-06-11"));

    const sentAt = async (memberId: string, kind: string) =>
      (await inbox(memberId, kind)).map((note) => note.createdAt);
    expect(await sentAt(kolkata.internId, "summary")).toEqual([at("09:00")]);
    expect(await sentAt(newYork.internId, "summary")).toEqual([ny("09:00")]);
    for (const person of [kolkata.internId, kolkata.memberId]) {
      expect(await sentAt(person, "nudge")).toEqual([at("19:00")]);
    }
    // New York's 7 PM on June 9 falls inside the run; June 10's doesn't.
    for (const person of [newYork.internId, newYork.memberId]) {
      expect(await sentAt(person, "nudge")).toEqual([ny("19:00", "2026-06-09")]);
    }
    // Each summary lists its own team's task, at its own team's time.
    const [kolkataNote] = await inbox(kolkata.internId, "summary");
    const [newYorkNote] = await inbox(newYork.internId, "summary");
    expect(kolkataNote?.body).toBe("Kolkata task (9 PM)");
    expect(newYorkNote?.body).toBe("New York task (8 PM)");
  });

  it("records each team's jobs for that team's day", async () => {
    const kolkata = await makeTeam();
    const newYork = await makeTeam();
    await setZone(newYork, NY);
    await addTask(kolkata, at("08:00"), { dueAt: at("21:00") });
    await runCron(runtime(), at("09:00"));

    const jobs = async (team: Team) =>
      Object.fromEntries(
        (await teamJobs(db(), team.teamId)).map((job) => [job.name.split(":")[2], job.at]),
      );
    expect(await jobs(kolkata)).toEqual({
      day: at("09:00"),
      summary: at("09:00"),
      review: at("09:00"),
      snapshot: at("09:00"),
    });
    // 9 AM in Kolkata is 11:30 PM in New York: its day's jobs ran, and its summary isn't due.
    expect(await jobs(newYork)).toEqual({
      day: at("09:00"),
      review: at("09:00"),
      snapshot: at("09:00"),
    });
    expect(zonedDay(at("09:00"), NY)).toBe("2026-06-09");
  });

  it("a summary cut short by the budget carries on next run, without repeating anyone", async () => {
    const team = await makeTeam();
    const extra: string[] = [];
    for (let i = 0; i < 17; i += 1) extra.push(await team.addMember(`Person ${i}`, "member"));
    for (const person of extra) {
      await team.grant(person, team.projectA);
      await addTask(team, at("08:00"), {
        dueAt: at("21:00"),
        assigneeId: person,
        remindBefore: false,
      });
    }
    await runCron(runtime(), at("09:00"));
    const got = async () => {
      const rows = await db().select().from(notifications).where(eq(notifications.kind, "summary"));
      return rows.map((row) => row.memberId);
    };
    expect(await got()).toHaveLength(15);
    expect(await teamJobs(db(), team.teamId)).not.toContainEqual(
      expect.objectContaining({ name: `team:${team.teamId}:summary` }),
    );
    await runCron(runtime(), at("09:05"));
    const all = await got();
    expect(all).toHaveLength(17);
    expect(new Set(all).size).toBe(17);
    await runCron(runtime(), at("09:10"));
    expect(await got()).toHaveLength(17);
  });

  it("ends internships on each team's own day", async () => {
    const kolkata = await makeTeam();
    const newYork = await makeTeam();
    await setZone(newYork, NY);
    const endsOn = at("00:00", "2026-06-11");
    const kolkataLeaver = await kolkata.addMember("Leaver", "member", "active", endsOn);
    const newYorkLeaver = await newYork.addMember("Leaver", "member", "active", endsOn);
    const status = async (id: string) =>
      (await db().select().from(members).where(eq(members.id, id)))[0]?.status;

    await runCron(runtime(), at("12:00"));
    // Just after midnight in Kolkata: a new day there, still June 10 afternoon in New York.
    await runCron(runtime(), at("00:05", "2026-06-11"));
    expect(await status(kolkataLeaver)).toBe("ended");
    expect(await status(newYorkLeaver)).toBe("active");
    await runCron(runtime(), ny("00:05", "2026-06-11"));
    expect(await status(newYorkLeaver)).toBe("ended");
  });
});

describe("telling owners who hasn't joined", () => {
  const DAY_MS = 24 * HOUR;

  it("after 3 days, once, to the owners only, by name", async () => {
    const team = await makeTeam();
    const waiting = await team.addMember("Asha", "member", "invited");
    const recent = await team.addMember("Ravi", "member", "invited");
    await db()
      .update(members)
      .set({ createdAt: at("10:00", "2026-06-07") })
      .where(eq(members.id, waiting));
    await db()
      .update(members)
      .set({ createdAt: at("10:00", "2026-06-08") })
      .where(eq(members.id, recent));

    await runCron(runtime(), at("12:00"));
    const notes = await inbox(team.adminId, "invite_waiting");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({
      title: "Not joined yet:",
      body: "Asha was invited 3 days ago and hasn't signed in",
      link: "/team",
    });
    expect(await inbox(team.memberId, "invite_waiting")).toEqual([]);
    expect(await inbox(team.internId, "invite_waiting")).toEqual([]);

    // Ravi's turn comes the next day, and Asha isn't mentioned again.
    await runCron(runtime(), at("12:00") + DAY_MS);
    const later = await inbox(team.adminId, "invite_waiting");
    expect(later.map((note) => note.body)).toEqual([
      "Asha was invited 3 days ago and hasn't signed in",
      "Ravi was invited 3 days ago and hasn't signed in",
    ]);
    await runCron(runtime(), at("12:00") + 2 * DAY_MS);
    expect(await inbox(team.adminId, "invite_waiting")).toHaveLength(2);
  });

  it("names several in one notice, and says nothing about someone who joined", async () => {
    const team = await makeTeam();
    const old = at("10:00", "2026-06-01");
    for (const name of ["Asha", "Ravi"]) {
      const id = await team.addMember(name, "member", "invited");
      await db().update(members).set({ createdAt: old }).where(eq(members.id, id));
    }
    const joined = await team.addMember("Joined", "member", "active");
    await db().update(members).set({ createdAt: old }).where(eq(members.id, joined));
    await runCron(runtime(), at("12:00"));
    const [note] = await inbox(team.adminId, "invite_waiting");
    expect(note?.body).toBe("Asha and Ravi were invited 3 days ago and haven't signed in");
  });

  it("never mentions another team's invites", async () => {
    const team = await makeTeam();
    const other = await makeTeam();
    const id = await other.addMember("Elsewhere", "member", "invited");
    await db()
      .update(members)
      .set({ createdAt: at("10:00", "2026-06-01") })
      .where(eq(members.id, id));
    await runCron(runtime(), at("12:00"));
    expect(await inbox(team.adminId, "invite_waiting")).toEqual([]);
    expect(await inbox(other.adminId, "invite_waiting")).toHaveLength(1);
  });
});

describe("the run itself", () => {
  it("saves its run time", async () => {
    await runCron(runtime(), at("12:00"));
    expect(await lastCronRun(db())).toBe(at("12:00"));
    await runCron(runtime(), at("12:05"));
    expect(await lastCronRun(db())).toBe(at("12:05"));
  });

  it("the scheduled handler runs it, at the time the trigger gives", async () => {
    const work: Promise<unknown>[] = [];
    scheduled(
      {
        scheduledTime: at("15:00"),
        cron: "*/5 * * * *",
        noRetry: () => undefined,
      } as ScheduledController,
      env,
      { waitUntil: (p: Promise<unknown>) => work.push(p) } as unknown as ExecutionContext,
    );
    await Promise.all(work);
    expect(await lastCronRun(db())).toBe(at("15:00"));
  });

  it("the admin dashboard's warning: over 15 minutes old, or never run", async () => {
    const team = await makeTeam();
    const health = (now: number) =>
      withClock(now, async () => {
        const res = await as(team.adminId, "/api/team/health");
        expect(res.status).toBe(200);
        return (await res.json()) as { lastCronAt: number | null; stale: boolean };
      });
    await runCron(runtime(), at("12:00"));
    expect(await health(at("12:14"))).toEqual({ lastCronAt: at("12:00"), stale: false });
    expect(await health(at("12:16"))).toEqual({ lastCronAt: at("12:00"), stale: true });
  });

  it("the health check is for admins", async () => {
    const team = await makeTeam();
    expect((await as(team.internId, "/api/team/health")).status).toBe(404);
    expect((await as(team.memberId, "/api/team/health")).status).toBe(404);
  });
});

describe("preferences", () => {
  const prefs = async (who: string) =>
    ((await (await as(who, "/api/me")).json()) as { preferences: Record<string, unknown> })
      .preferences;

  it("default to on, with the plan's quiet hours, and can be changed", async () => {
    const team = await makeTeam();
    expect(await prefs(team.internId)).toEqual({
      summary: true,
      taskDone: true,
      overdue: true,
      quietHours: { start: "22:00", end: "07:00" },
      preferredLanguage: null,
      emailSummary: false,
      emailReview: false,
    });
    const res = await as(team.internId, "/api/me/preferences", {
      method: "PATCH",
      body: { summary: false, quietHours: { start: "23:00", end: "06:30" } },
    });
    expect(res.status).toBe(200);
    expect(await prefs(team.internId)).toEqual({
      summary: false,
      taskDone: true,
      overdue: true,
      quietHours: { start: "23:00", end: "06:30" },
      preferredLanguage: null,
      emailSummary: false,
      emailReview: false,
    });
    expect((await prefs(team.adminId)).summary).toBe(true);
  });

  it.each([
    ["nothing", {}],
    ["a bad time", { quietHours: { start: "25:00", end: "07:00" } }],
    ["a wrong type", { summary: "yes" }],
    ["something unknown", { role: "admin" }],
  ])("rejects %s", async (_name, body) => {
    const team = await makeTeam();
    const res = await as(team.internId, "/api/me/preferences", { method: "PATCH", body });
    expect(res.status).toBe(400);
  });

  it("turning off done alerts stops them for that person only", async () => {
    const team = await makeTeam();
    const second = await team.addMember("Second", "admin");
    const id = await addTask(team, Date.now(), {}, team.adminId);
    await db().update(members).set({ notifyDone: false }).where(eq(members.id, team.adminId));
    await as(team.internId, `/api/tasks/${id}`, { method: "PATCH", body: { status: "done" } });
    expect(await inbox(team.adminId, "done")).toEqual([]);
    expect(await inbox(second, "done")).toEqual([]);
  });

  it("turning off overdue alerts stops the missed-deadline alert, for that person only", async () => {
    const team = await makeTeam();
    await addTask(team, at("09:00"), { dueAt: at("21:00") });
    await db().update(members).set({ notifyOverdue: false }).where(eq(members.id, team.adminId));
    await runCron(runtime(), at("21:01"));
    expect(await inbox(team.adminId, "missed")).toEqual([]);
    expect(await inbox(team.internId, "missed")).toHaveLength(1);
  });

  it("the new task form can skip telling the assignee", async () => {
    const team = await makeTeam();
    await addTask(team, Date.now(), { notifyAssignee: false });
    expect(await inbox(team.internId, "assigned")).toEqual([]);
    await addTask(team, Date.now(), {});
    expect(await inbox(team.internId, "assigned")).toHaveLength(1);
  });
});

describe("who a reminder can reach", () => {
  const NOW = at("09:00");

  it("not someone revoked, though admins still hear about the missed deadline", async () => {
    const team = await makeTeam();
    await addTask(team, NOW, { dueAt: at("21:00") });
    await db().update(members).set({ status: "revoked" }).where(eq(members.id, team.internId));
    await runCron(runtime(), at("18:00"));
    expect(await inbox(team.internId, "due_soon")).toEqual([]);
    await runCron(runtime(), at("21:01"));
    expect(await inbox(team.internId, "missed")).toEqual([]);
    expect(await inbox(team.adminId, "missed")).toHaveLength(1);
  });

  it("not someone taken off the project since", async () => {
    const team = await makeTeam();
    await addTask(team, NOW, { dueAt: at("21:00") });
    await db().run(`DELETE FROM project_access WHERE member_id = '${team.internId}'`);
    await runCron(runtime(), at("18:00"));
    expect(await inbox(team.internId, "due_soon")).toEqual([]);
  });
});

describe("away days (step 2.08)", () => {
  const away = (team: Team, memberId: string, fromDay: string, toDay: string) =>
    db().insert(unavailableDays).values({
      id: ulid(),
      teamId: team.teamId,
      memberId,
      fromDay,
      toDay,
      reason: "exams",
      createdBy: memberId,
      createdAt: Date.now(),
    });

  it("no due-soon reminder or push on a day they're away, and the reminder isn't saved for later", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00"), { dueAt: at("21:00") });
    await away(team, team.internId, DAY, DAY);
    await runCron(runtime(), at("18:00"));
    expect(await inbox(team.internId, "due_soon")).toEqual([]);
    await runCron(runtime(), at("18:05", "2026-06-11"));
    expect(await inbox(team.internId, "due_soon")).toEqual([]);
  });

  it("a missed deadline still reaches the admins, but not the person who is away", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00"), { dueAt: at("21:00") });
    await away(team, team.internId, "2026-06-09", "2026-06-11");
    await runCron(runtime(), at("21:01"));
    expect(await inbox(team.internId, "missed")).toEqual([]);
    expect(await inbox(team.adminId, "missed")).toHaveLength(1);
  });

  it("the day after the last away day, reminders are back", async () => {
    const team = await makeTeam();
    await addTask(team, at("08:00", "2026-06-11"), { dueAt: at("21:00", "2026-06-11") });
    await away(team, team.internId, "2026-06-09", DAY);
    await runCron(runtime(), at("18:00", "2026-06-11"));
    expect(await inbox(team.internId, "due_soon")).toHaveLength(1);
  });

  it("goes by the team's day: 23:50 IST on the away day is still skipped, 00:45 the next day is not", async () => {
    const team = await makeTeam();
    await away(team, team.internId, DAY, DAY);
    // Reminders 3 hours before: 23:45 on the away day, and 00:40 the day after.
    await addTask(team, at("08:00"), { title: "Late", dueAt: at("02:45", "2026-06-11") });
    await addTask(team, at("08:00"), { title: "Early", dueAt: at("03:40", "2026-06-11") });
    await runCron(runtime(), at("23:50"));
    expect(await inbox(team.internId, "due_soon")).toEqual([]);
    await runCron(runtime(), at("00:45", "2026-06-11"));
    const notes = await inbox(team.internId, "due_soon");
    expect(notes.map((n) => n.body).join(" ")).toContain("Early");
  });

  it("the same moment is a different day in New York", async () => {
    const team = await makeTeam();
    await setZone(team, "America/New_York");
    // 03:00 UTC on 11 June is 23:00 on 10 June in New York and 08:30 on 11 June in Kolkata.
    const moment = Date.parse("2026-06-11T03:00:00Z");
    await withClock(moment - HOUR, () =>
      as(team.adminId, "/api/tasks", {
        body: {
          projectId: team.projectA,
          title: "Night",
          assigneeId: team.internId,
          dueAt: moment + 3 * HOUR,
        },
      }),
    );
    await away(team, team.internId, "2026-06-11", "2026-06-11");
    await runCron(runtime(), moment);
    // In New York it's still the 10th, so they aren't away yet.
    expect(await inbox(team.internId, "due_soon")).toHaveLength(1);
  });

  it("no 9 AM summary and no 7 PM nudge on an away day; others still get theirs", async () => {
    const team = await makeTeam();
    const other = await team.addMember("Other", "member");
    await team.grant(other, team.projectA);
    await addTask(team, at("08:00"), { title: "Tonight", dueAt: at("21:00") });
    await addTask(team, at("08:00"), { title: "Theirs", dueAt: at("21:00"), assigneeId: other });
    await away(team, team.internId, DAY, DAY);
    await runCron(runtime(), at("09:00"));
    await runCron(runtime(), at("19:00"));
    expect(await inbox(team.internId, "summary")).toEqual([]);
    expect(await inbox(team.internId, "nudge")).toEqual([]);
    expect(await inbox(other, "summary")).toHaveLength(1);
    expect(await inbox(other, "nudge")).toHaveLength(1);
  });

  it("another team's away days change nothing here", async () => {
    const team = await makeTeam();
    const elsewhere = await makeTeam();
    await addTask(team, at("08:00"), { dueAt: at("21:00") });
    await away(elsewhere, elsewhere.internId, DAY, DAY);
    await runCron(runtime(), at("18:00"));
    expect(await inbox(team.internId, "due_soon")).toHaveLength(1);
  });
});
