import {
  endOfIstDay,
  formatDue,
  formatIstTime,
  isQuietHour,
  istDay,
  quietHoursEnd,
} from "@tishu/shared";
import { and, asc, eq, gt, inArray, isNull, lte, ne, sql } from "drizzle-orm";
import { ulid } from "ulid";
import { loadPeopleWhoCanSee } from "./auth/access";
import { clearOldAttempts } from "./auth/throttle";
import { type Db, getDb } from "./db/client";
import {
  auditLog,
  checkins,
  cronRuns,
  memberCodes,
  members,
  pairingCodes,
  pushSubscriptions,
  reminders,
  sessions,
  tasks,
  teams,
} from "./db/schema";
import { describeError } from "./lib/http";
import { notify, notifyAdmins, type Runtime } from "./notify";
import { sendPushes } from "./push";
import { runRepeatingTemplates } from "./templates";
import { log, newRequestId, withRequestId } from "./lib/log";

// A cron run gets 10 ms of CPU, like a request. Anything over the budget stays due, and the next run, 5 minutes later, picks
// it up. A push costs about 0.35 ms of CPU, so this leaves room for the queries around them.
const PEOPLE_PER_RUN = 15;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const END_INTERNSHIPS_BATCH = 25;
const CODE_WARNING_MS = 6 * HOUR_MS;
const LAST_RUN = "cron";
const LAST_DAILY = "daily";

// The 9 AM summary and the 7 PM nudge. If the cron was down, a run up to 3 hours late still sends them; after that it's too late.
const SUMMARY_UTC = { hour: 3, minute: 30 };
const NUDGE_UTC = { hour: 13, minute: 30 };
const WINDOW_MS = 3 * HOUR_MS;

function windowStart(now: number, { hour, minute }: { hour: number; minute: number }) {
  const today = new Date(now);
  const start = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
    hour,
    minute,
  );
  return now >= start && now < start + WINDOW_MS ? start : null;
}

/** Signs out everyone past their end date. Returns how many were handled. */
export async function endInternships(db: Db, now: number) {
  const ended = await db
    .select({ id: members.id, teamId: members.teamId })
    .from(members)
    .where(
      and(
        sql`${members.endsOn} IS NOT NULL`,
        lte(members.endsOn, now),
        ne(members.status, "revoked"),
      ),
    )
    .limit(END_INTERNSHIPS_BATCH);
  if (ended.length === 0) return 0;

  const ids = ended.map((m) => m.id);
  await db.batch([
    db.update(members).set({ status: "revoked" }).where(inArray(members.id, ids)),
    db.delete(pairingCodes).where(inArray(pairingCodes.memberId, ids)),
    db.delete(pushSubscriptions).where(inArray(pushSubscriptions.memberId, ids)),
    db.delete(sessions).where(inArray(sessions.memberId, ids)),
    db
      .delete(memberCodes)
      .where(and(inArray(memberCodes.memberId, ids), isNull(memberCodes.usedAt))),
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
};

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
  const due = task.dueAt === null ? "" : `, ${formatDue(task.dueAt, now)}`;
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
    .select({ id: members.id, quietHours: members.quietHours })
    .from(members)
    .where(and(eq(members.teamId, task.teamId), inArray(members.id, recipients)));
  const quiet = people.filter((person) => isQuietHour(now, person.quietHours));
  for (const person of quiet) {
    await db.insert(reminders).values({
      id: ulid(now),
      teamId: task.teamId,
      taskId: task.taskId,
      memberId: person.id,
      kind: `${kind}_push`,
      fireAt: quietHoursEnd(now, person.quietHours),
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
    })
    .from(reminders)
    .innerJoin(tasks, eq(tasks.id, reminders.taskId))
    .leftJoin(members, eq(members.id, tasks.assigneeId))
    .where(and(lte(reminders.fireAt, now), isNull(reminders.sentAt)))
    .orderBy(asc(reminders.fireAt), asc(reminders.id))
    .limit(budget.left);

  for (const row of due) {
    // Marked first, so a crash can't send it twice. A reminder lost to a crash matters less than one repeated every 5 minutes.
    await db.update(reminders).set({ sentAt: now }).where(eq(reminders.id, row.id));
    if (row.status === "done" || row.archivedAt !== null) continue;

    if (row.kind.endsWith("_push")) {
      budget.left -= 1;
      const message = reminderMessage(row.kind.replace(/_push$/, ""), row, now);
      runtime.waitUntil(
        sendPushes(
          db,
          runtime.keys,
          { teamId: row.teamId, memberIds: [row.memberId], message },
          now,
          runtime.fetchFn,
        ).catch((error: Error) =>
          log.error("Couldn't send a held push", { cause: describeError(error) }),
        ),
      );
      continue;
    }

    const message = reminderMessage(row.kind, row, now);
    // Someone revoked, or taken off the project since, couldn't open it. Admins still hear about a missed deadline.
    const people = await loadPeopleWhoCanSee(db, row.teamId, row.projectId);
    const assignee = people.some((person) => person.id === row.memberId) ? [row.memberId] : [];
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

/** Warns admins 6 hours before an unused member code expires, once per code. */
async function warnUnusedCodes(runtime: Runtime, now: number, budget: Budget) {
  const { db } = runtime;
  if (budget.left <= 0) return;
  const codes = await db
    .select({
      id: memberCodes.id,
      teamId: memberCodes.teamId,
      name: members.name,
      expiresAt: memberCodes.expiresAt,
    })
    .from(memberCodes)
    .innerJoin(members, eq(members.id, memberCodes.memberId))
    .where(
      and(
        isNull(memberCodes.usedAt),
        isNull(memberCodes.warnedAt),
        gt(memberCodes.expiresAt, now),
        lte(memberCodes.expiresAt, now + CODE_WARNING_MS),
        ne(members.status, "revoked"),
      ),
    )
    .limit(budget.left);

  for (const code of codes) {
    await db.update(memberCodes).set({ warnedAt: now }).where(eq(memberCodes.id, code.id));
    const sent = await notifyAdmins(
      runtime,
      { teamId: code.teamId, actorId: null },
      {
        kind: "code_unused",
        title: code.name,
        body: `hasn't joined yet. Their code expires at ${formatIstTime(code.expiresAt)}.`,
        link: "/admin",
      },
      now,
    );
    budget.left -= sent.length;
  }
}

/** Each person's own day, at 9 AM IST. Nobody gets a summary of nothing. A person it reached is skipped on later runs. */
async function sendSummaries(runtime: Runtime, now: number, budget: Budget, since: number) {
  const { db } = runtime;
  if (budget.left <= 0) return;
  const endOfToday = endOfIstDay(istDay(now));

  const people = await db.all<{ id: string; team_id: string }>(sql`
    SELECT m.id, m.team_id FROM members m
    WHERE m.status = 'active' AND m.notify_summary = 1
      AND EXISTS (
        SELECT 1 FROM tasks t
        WHERE t.assignee_id = m.id AND t.team_id = m.team_id AND t.status <> 'done'
          AND t.archived_at IS NULL AND t.due_at IS NOT NULL AND t.due_at <= ${endOfToday}
      )
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.member_id = m.id AND n.kind = 'summary' AND n.created_at >= ${since}
      )
    LIMIT ${budget.left}`);

  for (const person of people) {
    const open = await db
      .select({ title: tasks.title, dueAt: tasks.dueAt })
      .from(tasks)
      .where(
        and(
          eq(tasks.assigneeId, person.id),
          eq(tasks.teamId, person.team_id),
          ne(tasks.status, "done"),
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
      .map((task) => `${task.title} (${formatIstTime(task.dueAt ?? 0, { short: true })})`)
      .join(" and ");
    const more = today.length > 3 ? ` and ${today.length - 3} more` : "";
    const late = overdue > 0 ? `${list ? ". " : ""}${overdue} overdue` : "";

    await notify(
      runtime,
      { teamId: person.team_id, actorId: null, memberIds: [person.id] },
      {
        kind: "summary",
        title: today.length > 0 ? "Due today:" : "Overdue:",
        body: `${list}${more}${late}`,
        link: "/",
      },
      now,
    );
    budget.left -= 1;
  }
}

/** At 7 PM IST, anyone who hasn't posted today's check-in. */
async function sendNudges(runtime: Runtime, now: number, budget: Budget, since: number) {
  const { db } = runtime;
  if (budget.left <= 0) return;
  const today = istDay(now);

  const people = await db.all<{ id: string; team_id: string }>(sql`
    SELECT m.id, m.team_id FROM members m
    WHERE m.status = 'active'
      AND NOT EXISTS (
        SELECT 1 FROM ${checkins} c WHERE c.member_id = m.id AND c.day = ${today}
      )
      AND NOT EXISTS (
        SELECT 1 FROM notifications n
        WHERE n.member_id = m.id AND n.kind = 'nudge' AND n.created_at >= ${since}
      )
    LIMIT ${budget.left}`);

  for (const person of people) {
    await notify(
      runtime,
      { teamId: person.team_id, actorId: null, memberIds: [person.id] },
      { kind: "nudge", title: "Daily check-in:", body: "How did today go?", link: "/checkin" },
      now,
    );
    budget.left -= 1;
  }
}

async function saveRun(db: Db, name: string, now: number) {
  await db
    .insert(cronRuns)
    .values({ name, lastRunAt: now })
    .onConflictDoUpdate({ target: cronRuns.name, set: { lastRunAt: now } });
}

/** Once per IST day. If there's more to do than one batch, the next run carries on. */
async function runDaily(db: Db, now: number) {
  const [last] = await db
    .select({ at: cronRuns.lastRunAt })
    .from(cronRuns)
    .where(eq(cronRuns.name, LAST_DAILY));
  if (last && istDay(last.at) === istDay(now)) return;
  await clearOldAttempts(db, now);
  const handled = await endInternships(db, now);
  if (handled < END_INTERNSHIPS_BATCH) await saveRun(db, LAST_DAILY, now);
}

/** Everything the 5-minute cron trigger does. */
export async function runCron(runtime: Runtime, now: number) {
  const { db } = runtime;
  const budget: Budget = { left: PEOPLE_PER_RUN };

  await sendDueReminders(runtime, now, budget);
  await warnUnusedCodes(runtime, now, budget);
  const summary = windowStart(now, SUMMARY_UTC);
  if (summary !== null) await sendSummaries(runtime, now, budget, summary);
  const nudge = windowStart(now, NUDGE_UTC);
  if (nudge !== null) await sendNudges(runtime, now, budget, nudge);
  budget.left -= await runRepeatingTemplates(runtime, now, budget.left);
  await runDaily(db, now);
  await saveRun(db, LAST_RUN, now);
  return { peopleLeft: budget.left };
}

export async function lastCronRun(db: Db) {
  const [row] = await db
    .select({ at: cronRuns.lastRunAt })
    .from(cronRuns)
    .where(eq(cronRuns.name, LAST_RUN));
  return row?.at ?? null;
}

export function scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
  const runtime: Runtime = {
    db: getDb(env),
    keys: env,
    waitUntil: (work) => ctx.waitUntil(work),
  };
  // Each run gets its own id, like a request, so its log lines can be found together.
  ctx.waitUntil(
    withRequestId(`cron-${newRequestId()}`, () => runCron(runtime, controller.scheduledTime)).catch(
      (error: Error) => {
        // Logs the cause, not Drizzle's message, which holds query parameters. Rethrown so Workers Logs marks the run failed.
        log.error("Cron run failed", { cause: describeError(error) });
        throw error;
      },
    ),
  );
}
