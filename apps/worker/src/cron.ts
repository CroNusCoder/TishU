import { sweepConnector } from "./connector/oauth";
import { isReadOnly } from "./lib/read-only";
import {
  HANDED_IN_STATUSES,
  isHandedIn,
  formatDueIn,
  formatZonedTime,
  isQuietHour,
  quietHoursEnd,
  todayIn,
  weekdayOf,
  zonedDateTime,
  zonedDay,
} from "@tishu/shared";
import { and, asc, eq, gte, inArray, isNull, like, lt, lte, notInArray, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "./auth/access";
import { clearOldAttempts } from "./auth/throttle";
import { clearOldEmailCodes } from "./auth/email-code";
import { clearOldSetupGrants } from "./auth/setup-grant";
import { clearOldTrialPasses } from "./auth/trial-pass";
import { deleteExpiredApplicants } from "./lib/trials";
import { clearOldOperatorSessions } from "./operator/session";
import { type Db, getDb } from "./db/client";
import {
  aiCache,
  auditLog,
  checkins,
  cronRuns,
  members,
  pushSubscriptions,
  reminders,
  sessions,
  tasks,
  teams,
  unavailableDays,
} from "./db/schema";
import { EXPECTED_ROLES } from "./lib/checkins";
import { isWorkingDay } from "./lib/streaks";
import { FALLBACK_BATCH, handOverLeftovers } from "./lib/handover";
import { describeError } from "./lib/http";
import { notify, notifyAdmins, pushBatchSender, type Runtime } from "./notify";
import { sendPushes } from "./push";
import { runRepeatingTemplates } from "./templates";
import { log, newRequestId, withRequestId } from "./lib/log";
import { compileWeeklyReview } from "./lib/weekly-review";
import { summaryEmail } from "./email/messages";
import { emailReview } from "./email/review";
import { clearOldEmailLog, mailerFor, sendEmail } from "./email/send";
import { snapshotMap } from "./lib/map-history";
import { liveRooms } from "./live/announce";
import { runPurgeJobs } from "./data/deletion";
import { runExportJobs } from "./data/export";
import { recordServerError } from "./monitor/counts";
import { type MonitorInput, runMonitor } from "./monitor/run";

/** A piece of export the cron builds: small, as the run shares its 10 ms with everything else. */
const CRON_EXPORT_BYTES = 256 * 1024;

export async function runDataJobs(storage: { DB: D1Database; FILES: R2Bucket }, now: number) {
  try {
    await runExportJobs(storage, now, CRON_EXPORT_BYTES);
    await runPurgeJobs(storage, now);
  } catch (error) {
    // A failed piece is run again next time; the other jobs still run.
    log.error("Data job failed", { cause: describeError(error as Error) });
  }
}

// A cron run gets 10 ms of CPU, like a request. Anything over the budget stays due, and the next run, 5 minutes later, picks
// it up. A push costs about 0.35 ms of CPU, so this leaves room for the queries around them.
const PEOPLE_PER_RUN = 15;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const END_INTERNSHIPS_BATCH = 25;
const LAST_RUN = "cron";
const LAST_DAILY = "daily";
const INVITE_WAIT_MS = 3 * 24 * HOUR_MS;

// The 9 AM summary and the 7 PM nudge, on each team's own clock. If the cron was down, a run up to 3 hours late still
// sends them; after that it's too late.
const SUMMARY_AT = "09:00";
const NUDGE_AT = "19:00";
const WINDOW_MS = 3 * HOUR_MS;

type Team = { id: string; name: string; timezone: string; workingDays: unknown };

/** When today's `time` started on the team's clock, if `now` is within the window after it. */
function teamWindow(now: number, team: Team, time: string) {
  const start = zonedDateTime(zonedDay(now, team.timezone), time, team.timezone);
  return now >= start && now < start + WINDOW_MS ? start : null;
}

/** `cron_runs` row for one team's job: done for the day once it's finished on the team's today. */
const jobName = (team: Team, job: string) => `team:${team.id}:${job}`;

async function doneToday(db: Db, team: Team, job: string, now: number) {
  const [row] = await db
    .select({ at: cronRuns.lastRunAt })
    .from(cronRuns)
    .where(eq(cronRuns.name, jobName(team, job)));
  return row !== undefined && zonedDay(row.at, team.timezone) === zonedDay(now, team.timezone);
}

/** Signs out everyone past their end date, on one team or all of them. Returns how many were handled. */
export async function endInternships(db: Db, now: number, teamId?: string) {
  const ended = await db
    .select({ id: members.id, teamId: members.teamId })
    .from(members)
    .where(
      and(
        teamId === undefined ? undefined : eq(members.teamId, teamId),
        sql`${members.endsOn} IS NOT NULL`,
        lte(members.endsOn, now),
        inArray(members.status, ["invited", "active"]),
      ),
    )
    .limit(END_INTERNSHIPS_BATCH);
  if (ended.length === 0) return 0;

  const ids = ended.map((m) => m.id);
  await db.batch([
    db.update(members).set({ status: "ended" }).where(inArray(members.id, ids)),
    db.delete(pushSubscriptions).where(inArray(pushSubscriptions.memberId, ids)),
    db.delete(sessions).where(inArray(sessions.memberId, ids)),
    db
      .update(teams)
      .set({ changedAt: now })
      .where(
        inArray(
          teams.id,
          ended.map((m) => m.teamId),
        ),
      ),
    ...ended.map((m) =>
      db.insert(auditLog).values({
        id: ulid(now),
        teamId: m.teamId,
        action: "member.ended",
        target: m.id,
        at: now,
      }),
    ),
  ]);
  return ended.length;
}

type Budget = { left: number };

type DueRow = {
  id: string;
  kind: string;
  memberId: string;
  teamId: string;
  taskId: string;
  title: string;
  status: string;
  dueAt: number | null;
  archivedAt: number | null;
  assigneeName: string | null;
  projectId: string;
  timezone: string;
};

/** Step 2.08: whether a member is away on `day`, a calendar day in their team's timezone. */
async function isAway(db: Db, memberId: string, day: string) {
  const [row] = await db
    .select({ id: unavailableDays.id })
    .from(unavailableDays)
    .where(
      and(
        eq(unavailableDays.memberId, memberId),
        lte(unavailableDays.fromDay, day),
        gte(unavailableDays.toDay, day),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The SQL condition "member `m` isn't away on `day`", for the team-wide sends. */
const notAway = (day: string) => sql`NOT EXISTS (
  SELECT 1 FROM unavailable_days u
  WHERE u.member_id = m.id AND u.from_day <= ${day} AND u.to_day >= ${day}
)`;

/** The words for a reminder, so a held-back push says the same as the inbox did. */
function reminderMessage(kind: string, task: DueRow, now: number) {
  const link = `/tasks/${task.taskId}`;
  if (kind === "missed") {
    return {
      title: "Missed deadline:",
      body: `${task.title} · ${task.assigneeName ?? "nobody"}`,
      link,
    };
  }
  const due = task.dueAt === null ? "" : `, ${formatDueIn(task.dueAt, now, task.timezone)}`;
  return { title: "Due soon:", body: `${task.title}${due}`, link };
}

/** "Reminders wait until morning; the inbox still updates" (tech-plan §7): anyone in quiet hours gets the push when they end. */
async function holdPushes(
  db: Db,
  { recipients, task, kind }: { recipients: string[]; task: DueRow; kind: string },
  now: number,
) {
  if (recipients.length === 0) return;
  const people = await db
    .select({ id: members.id, quietHours: members.quietHours, timeZone: teams.timezone })
    .from(members)
    .innerJoin(teams, eq(teams.id, members.teamId))
    .where(and(eq(members.teamId, task.teamId), inArray(members.id, recipients)));
  const quiet = people.filter((person) => isQuietHour(now, person.quietHours, person.timeZone));
  for (const person of quiet) {
    await db.insert(reminders).values({
      id: ulid(now),
      teamId: task.teamId,
      taskId: task.taskId,
      memberId: person.id,
      kind: `${kind}_push`,
      fireAt: quietHoursEnd(now, person.quietHours, person.timeZone),
    });
  }
}

async function sendDueReminders(runtime: Runtime, now: number, budget: Budget) {
  const { db } = runtime;
  const due: DueRow[] = await db
    .select({
      id: reminders.id,
      kind: reminders.kind,
      memberId: reminders.memberId,
      teamId: reminders.teamId,
      taskId: reminders.taskId,
      title: tasks.title,
      status: tasks.status,
      dueAt: tasks.dueAt,
      archivedAt: tasks.archivedAt,
      assigneeName: members.name,
      projectId: tasks.projectId,
      timezone: teams.timezone,
    })
    .from(reminders)
    .innerJoin(tasks, eq(tasks.id, reminders.taskId))
    .innerJoin(teams, eq(teams.id, reminders.teamId))
    .leftJoin(members, eq(members.id, tasks.assigneeId))
    .where(and(lte(reminders.fireAt, now), isNull(reminders.sentAt)))
    .orderBy(asc(reminders.fireAt), asc(reminders.id))
    .limit(budget.left);

  for (const row of due) {
    // Marked first, so a crash can't send it twice. A reminder lost to a crash matters less than one repeated every 5 minutes.
    await db.update(reminders).set({ sentAt: now }).where(eq(reminders.id, row.id));
    if (isHandedIn(row.status) || row.archivedAt !== null) continue;
    // Nobody is reminded on a day they're away. A missed deadline still reaches the admins.
    const away = await isAway(db, row.memberId, zonedDay(now, row.timezone));

    if (row.kind.endsWith("_push")) {
      if (away) continue;
      budget.left -= 1;
      const message = reminderMessage(row.kind.replace(/_push$/, ""), row, now);
      runtime.waitUntil(
        sendPushes(
          db,
          runtime.keys,
          { teamId: row.teamId, memberIds: [row.memberId], message },
          now,
          runtime.fetchFn,
          runtime.sendLater,
        ).catch((error: Error) =>
          log.error("Couldn't send a held push", { cause: describeError(error) }),
        ),
      );
      continue;
    }

    const message = reminderMessage(row.kind, row, now);
    // Someone revoked, or taken off the project since, couldn't open it. Admins still hear about a missed deadline.
    const people = await loadPeopleWhoCanSee(db, row.teamId, row.projectId);
    const assignee =
      !away && people.some((person) => person.id === row.memberId) ? [row.memberId] : [];
    const target = { teamId: row.teamId, actorId: null };
    const sent =
      row.kind === "missed"
        ? await notifyAdmins(
            runtime,
            { ...target, also: assignee },
            { kind: "missed", ...message },
            now,
          )
        : await notify(
            runtime,
            { ...target, memberIds: assignee },
            { kind: "due_soon", ...message },
            now,
          );
    budget.left -= sent.length;
    await holdPushes(db, { recipients: sent, task: row, kind: row.kind }, now);
  }
}

/**
 * 9 AM on the team's clock: each person's own day. Nobody gets a summary of nothing, and a person it reached is skipped on
 * later runs. Returns whether everyone due one has had it, so the team's job can be marked done for the day.
 */
async function sendSummaries(
  runtime: Runtime,
  team: Team,
  now: number,
  budget: Budget,
  since: number,
) {
  const { db } = runtime;
  if (budget.left <= 0) return false;
  const endOfToday = todayIn(team.timezone, now).end;
  const today = zonedDay(now, team.timezone);
  const asked = budget.left;

  // Step 5.02: by notification, by email or both, as each person chose. Someone is done for the day once each way they
  // chose has its row: a notification, or an email_log row (sent, failed or held back alike, so nothing is retried).
  const mailOn = runtime.mailer ? 1 : 0;
  const people = await db.all<{
    id: string;
    email: string | null;
    wantsPush: number;
    wantsEmail: number;
    notified: number;
    emailed: number;
  }>(sql`
    SELECT * FROM (
      SELECT m.id, m.email,
        m.notify_summary AS wantsPush,
        (${mailOn} = 1 AND m.email_summary = 1 AND m.email IS NOT NULL) AS wantsEmail,
        EXISTS (
          SELECT 1 FROM notifications n
          WHERE n.member_id = m.id AND n.kind = 'summary' AND n.created_at >= ${since}
        ) AS notified,
        EXISTS (
          SELECT 1 FROM email_log e
          WHERE e.member_id = m.id AND e.kind = 'summary' AND e.created_at >= ${since}
        ) AS emailed
      FROM members m
      WHERE m.team_id = ${team.id} AND m.status = 'active'
        AND ${notAway(today)}
        AND EXISTS (
          SELECT 1 FROM tasks t
          WHERE t.assignee_id = m.id AND t.team_id = m.team_id AND t.status NOT IN ('submitted', 'done')
            AND t.archived_at IS NULL AND t.due_at IS NOT NULL AND t.due_at <= ${endOfToday}
        )
    )
    WHERE (wantsPush = 1 AND notified = 0) OR (wantsEmail = 1 AND emailed = 0)
    ORDER BY id
    LIMIT ${asked}`);

  for (const person of people) {
    const open = await db
      .select({ title: tasks.title, dueAt: tasks.dueAt })
      .from(tasks)
      .where(
        and(
          eq(tasks.assigneeId, person.id),
          eq(tasks.teamId, team.id),
          notInArray(tasks.status, [...HANDED_IN_STATUSES]),
          isNull(tasks.archivedAt),
          lte(tasks.dueAt, endOfToday),
        ),
      )
      .orderBy(asc(tasks.dueAt))
      .limit(20);

    const today = open.filter((task) => (task.dueAt ?? 0) >= now);
    const overdue = open.length - today.length;
    const list = today
      .slice(0, 3)
      .map(
        (task) =>
          `${task.title} (${formatZonedTime(task.dueAt ?? 0, team.timezone, { short: true })})`,
      )
      .join(" and ");
    const more = today.length > 3 ? ` and ${today.length - 3} more` : "";
    const late = overdue > 0 ? `${list ? ". " : ""}${overdue} overdue` : "";

    const title = today.length > 0 ? "Due today:" : "Overdue:";
    const body = `${list}${more}${late}`;
    if (person.wantsPush === 1 && person.notified === 0) {
      await notify(
        runtime,
        { teamId: team.id, actorId: null, memberIds: [person.id] },
        { kind: "summary", title, body, link: "/" },
        now,
      );
    }
    if (runtime.mailer && person.wantsEmail === 1 && person.emailed === 0 && person.email) {
      const { config, sender } = runtime.mailer;
      await sendEmail(
        db,
        config,
        sender,
        {
          teamId: team.id,
          memberId: person.id,
          to: person.email,
          kind: "summary",
          message: summaryEmail({ teamName: team.name, appOrigin: config.appOrigin, title, body }),
        },
        now,
      );
    }
    budget.left -= 1;
  }
  return people.length < asked;
}

/**
 * 7 PM on the team's clock: the leads and members who haven't posted today's check-in. Returns whether everyone has been
 * looked at.
 */
async function sendNudges(
  runtime: Runtime,
  team: Team,
  now: number,
  budget: Budget,
  since: number,
) {
  const { db } = runtime;
  if (budget.left <= 0) return false;
  const today = zonedDay(now, team.timezone);
  // Step 3.05: nobody is asked on the team's days off. The day still counts as done.
  if (!isWorkingDay(team, weekdayOf(today))) return true;

  const people = await db.all<{ id: string; last_day: string | null }>(sql`
    SELECT m.id, (SELECT MAX(c.day) FROM ${checkins} c WHERE c.member_id = m.id) AS last_day
    FROM members m
    WHERE m.team_id = ${team.id} AND m.status = 'active' AND m.role IN (${sql.join(
      EXPECTED_ROLES.map((role) => sql`${role}`),
      sql`, `,
    )})
      AND ${notAway(today)}
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.member_id = m.id AND n.kind = 'nudge' AND n.created_at >= ${since}
      )
    ORDER BY m.id`);

  for (const person of people) {
    if (person.last_day === today) continue;
    if (budget.left <= 0) return false;
    await notify(
      runtime,
      { teamId: team.id, actorId: null, memberIds: [person.id] },
      { kind: "nudge", title: "Daily check-in:", body: "How did today go?", link: "/checkin" },
      now,
    );
    budget.left -= 1;
  }
  return true;
}

/**
 * Tells the owners about anyone invited 3 days ago or more who still hasn't signed in, once per person. The audit log
 * records who has been mentioned, so a repeated run or day says nothing new.
 */
async function tellOwnersAboutWaitingInvites(runtime: Runtime, team: Team, now: number) {
  const { db } = runtime;
  const waiting = await db.all<{ id: string; name: string }>(sql`
    SELECT m.id, m.name FROM members m
    WHERE m.team_id = ${team.id} AND m.status = 'invited' AND m.created_at <= ${now - INVITE_WAIT_MS}
      AND NOT EXISTS (
        SELECT 1 FROM audit_log a
        WHERE a.team_id = m.team_id AND a.action = 'member.invite_waiting' AND a.target = m.id
      )
    ORDER BY m.created_at
    LIMIT 10`);
  if (waiting.length === 0) return;

  const owners = await db
    .select({ id: members.id })
    .from(members)
    .where(
      and(eq(members.teamId, team.id), eq(members.role, "owner"), eq(members.status, "active")),
    );
  await db.batch([
    db.insert(auditLog).values({
      id: ulid(now),
      teamId: team.id,
      action: "member.invite_waiting",
      target: waiting[0]?.id ?? null,
      at: now,
    }),
    ...waiting.slice(1).map((person) =>
      db.insert(auditLog).values({
        id: ulid(now),
        teamId: team.id,
        action: "member.invite_waiting",
        target: person.id,
        at: now,
      }),
    ),
  ]);
  const names = waiting.map((person) => person.name);
  const who =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
  await notify(
    runtime,
    { teamId: team.id, actorId: null, memberIds: owners.map((owner) => owner.id) },
    {
      kind: "invite_waiting",
      title: "Not joined yet:",
      body: `${who} ${names.length === 1 ? "was" : "were"} invited 3 days ago and ${
        names.length === 1 ? "hasn't" : "haven't"
      } signed in`,
      link: "/team",
    },
    now,
  );
}

async function saveRun(db: Db, name: string, now: number) {
  await db
    .insert(cronRuns)
    .values({ name, lastRunAt: now })
    .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: now } });
}

/** Once per team day: end internships that are over, and say who hasn't joined. A big batch carries on next run. */
async function runTeamDay(runtime: Runtime, team: Team, now: number) {
  if (await doneToday(runtime.db, team, "day", now)) return;
  const handled = await endInternships(runtime.db, now, team.id);
  // Step 3.08: their open tabs lose the live connection too.
  if (handled > 0 && runtime.live) {
    await runtime.live
      .recheck(team.id)
      .catch((error: Error) =>
        log.warn("Couldn't reach the live room", { cause: describeError(error) }),
      );
  }
  if (handled >= END_INTERNSHIPS_BATCH) return;
  // Step 2.12: whatever people who have left still hold goes to the branch owner above it.
  if ((await handOverLeftovers(runtime, team.id, now)) >= FALLBACK_BATCH) return;
  await tellOwnersAboutWaitingInvites(runtime, team, now);
  await saveRun(runtime.db, jobName(team, "day"), now);
}

/** How long a cached AI answer is kept (step 4.03). Edits make new rows, so old ones would pile up. */
export const AI_CACHE_DAYS = 180;

export const clearOldAiAnswers = (db: Db, now: number) =>
  db.delete(aiCache).where(lt(aiCache.createdAt, now - AI_CACHE_DAYS * 86_400_000));

/** Housekeeping with no team: once per UTC day. */
async function runDaily(db: Db, now: number) {
  const [last] = await db
    .select({ at: cronRuns.lastRunAt })
    .from(cronRuns)
    .where(eq(cronRuns.name, LAST_DAILY));
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  if (last && day(last.at) === day(now)) return;
  await clearOldAttempts(db, now);
  await clearOldSetupGrants(db, now);
  await clearOldOperatorSessions(db, now);
  // Step 3.01: expired codes and tokens, and registered apps nobody approved.
  await sweepConnector(db, now);
  // Step 4.03: cached AI answers made more than six months ago.
  await clearOldAiAnswers(db, now);
  // Step 5.02: the email log after a year. Its unsubscribe links stop working then too; the setting still turns it off.
  await clearOldEmailLog(db, now);
  // Step 5.03: sign-in codes a day after they ran out.
  await clearOldEmailCodes(db, now);
  // Step 5.12: trial passes that ran out, and applicants who didn't join, past the retention period.
  await clearOldTrialPasses(db, now);
  for (let batch = 0; batch < 20; batch++) {
    if ((await deleteExpiredApplicants(db, now)) < 50) break;
  }
  await saveRun(db, LAST_DAILY, now);
}

/**
 * Everything the 5-minute cron trigger does (step 2.03). Reminders first, then each team on its own clock: the 9 AM
 * summary, the 7 PM nudge and the once-a-day jobs. `cron_runs` records each team's job for its day, so a repeated run
 * sends nothing twice; people already told are skipped as well, in case a run stops halfway.
 */
export async function runCron(runtime: Runtime, now: number) {
  const { db } = runtime;
  const budget: Budget = { left: PEOPLE_PER_RUN };

  await sendDueReminders(runtime, now, budget);
  const allTeams = await db
    .select({
      id: teams.id,
      name: teams.name,
      timezone: teams.timezone,
      workingDays: teams.workingDays,
      suspendedAt: teams.suspendedAt,
    })
    .from(teams)
    .orderBy(asc(teams.id));
  for (const team of allTeams) {
    // Step 5.07: a suspended team is read-only, so it gets no summaries, nudges or new weekly reviews meanwhile. The
    // day's housekeeping (internships that end, work handed over) still runs: it protects the team.
    if (team.suspendedAt !== null) {
      await runTeamDay(runtime, team, now);
      continue;
    }
    const summary = teamWindow(now, team, SUMMARY_AT);
    if (summary !== null && !(await doneToday(db, team, "summary", now))) {
      if (await sendSummaries(runtime, team, now, budget, summary)) {
        await saveRun(db, jobName(team, "summary"), now);
      }
    }
    const nudge = teamWindow(now, team, NUDGE_AT);
    if (nudge !== null && !(await doneToday(db, team, "nudge", now))) {
      if (await sendNudges(runtime, team, now, budget, nudge)) {
        await saveRun(db, jobName(team, "nudge"), now);
      }
    }
    await runTeamDay(runtime, team, now);
    // Step 3.02: last week's review, on the team's Monday (or the next day the cron runs, if Monday was missed).
    if (!(await doneToday(db, team, "review", now))) {
      const reviewId = await compileWeeklyReview(db, team, now);
      await saveRun(db, jobName(team, "review"), now);
      // Step 5.02: the people who publish it hear it's ready to check, if they asked for review emails.
      if (reviewId && runtime.mailer) {
        budget.left -= await emailReview(db, runtime.mailer, team, reviewId, "draft", now);
      }
    }
    // Step 3.07: how each project stood when yesterday ended, for the map's history. A big team carries on next run.
    if (!(await doneToday(db, team, "snapshot", now)) && (await snapshotMap(db, team, now))) {
      await saveRun(db, jobName(team, "snapshot"), now);
    }
  }
  budget.left -= await runRepeatingTemplates(runtime, now, budget.left);
  // Step 5.06: one small piece of an export nobody is watching, and of removing a deleted team.
  if (runtime.storage) await runDataJobs(runtime.storage, now);
  await runDaily(db, now);
  await saveRun(db, LAST_RUN, now);
  return { peopleLeft: budget.left };
}

/** Team jobs recorded in `cron_runs`, for the tests and the admin dashboard. */
export async function teamJobs(db: Db, teamId: string) {
  return db
    .select({ name: cronRuns.name, at: cronRuns.lastRunAt })
    .from(cronRuns)
    .where(like(cronRuns.name, `team:${teamId}:%`));
}

export async function lastCronRun(db: Db) {
  const [row] = await db
    .select({ at: cronRuns.lastRunAt })
    .from(cronRuns)
    .where(eq(cronRuns.name, LAST_RUN));
  return row?.at ?? null;
}

/**
 * Step 5.08: one scheduled run: the jobs, then the monitor. A failed run counts as a server error, and the monitor
 * still runs after it, so a cron that keeps failing raises the errors alert.
 */
export async function runScheduled(
  runtime: Runtime,
  env: MonitorInput["env"],
  now: number,
  fetchFn?: typeof fetch,
) {
  const previousRun = await lastCronRun(runtime.db);
  let failure: unknown = null;
  try {
    await runCron(runtime, now);
  } catch (error) {
    failure = error;
    await recordServerError(runtime.db, now);
  }
  try {
    await runMonitor(
      { db: runtime.db, env, mailer: runtime.mailer ?? null, previousRun, fetchFn },
      now,
    );
  } catch (error) {
    log.error("Monitor run failed", { cause: describeError(error as Error) });
  }
  if (failure) throw failure;
}

export function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
  // Read-only (step 2.14): every job writes, so none runs. They start again on the first run after it is turned off;
  // a summary or nudge whose time passed meanwhile is skipped for that day. The health check says "paused".
  if (isReadOnly(env)) {
    log.info("Cron skipped: read-only");
    return;
  }
  const runtime: Runtime = {
    db: getDb(env),
    keys: env,
    waitUntil: (work) => ctx.waitUntil(work),
    sendLater: pushBatchSender(env),
    live: liveRooms(env),
    mailer: mailerFor(env) ?? undefined,
    storage: env,
  };
  // Each run gets its own id, like a request, so its log lines can be found together.
  ctx.waitUntil(
    withRequestId(`cron-${newRequestId()}`, () =>
      runScheduled(runtime, env, controller.scheduledTime),
    ).catch((error: Error) => {
      // Logs the cause, not Drizzle's message, which holds query parameters. Rethrown so Workers Logs marks the run failed.
      log.error("Cron run failed", { cause: describeError(error) });
      throw error;
    }),
  );
}
