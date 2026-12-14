import type { NotificationKind } from "@tishu/shared";
import { and, eq, inArray } from "drizzle-orm";
import { ulid } from "ulid";
import { inIds } from "./auth/access";
import { type Db, getDb } from "./db/client";
import { members, notifications, teams } from "./db/schema";
import { describeError } from "./lib/http";
import { type FetchFn, type PushKeys, sendPushes } from "./push";
import { log } from "./lib/log";

export type Notice = {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  link?: string | null;
};

/** What `notify` needs to write rows and to send pushes after the response has gone. */
export type Runtime = {
  db: Db;
  keys: PushKeys;
  waitUntil: (work: Promise<unknown>) => void;
  fetchFn?: FetchFn;
};

export const runtimeFor = (c: {
  env: Env;
  executionCtx: { waitUntil: (work: Promise<unknown>) => void };
}): Runtime => ({
  db: getDb(c.env),
  keys: c.env,
  waitUntil: (work) => c.executionCtx.waitUntil(work),
});

/** A short piece of someone's words for a notification. */
export const snippet = (text: string, length = 120) =>
  text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;

/** Team.dc.html's toggles. Everything else always goes through. */
const OPT_OUT_COLUMNS = {
  summary: members.notifySummary,
  done: members.notifyDone,
  missed: members.notifyOverdue,
};

async function withoutThoseWhoOptedOut(
  db: Db,
  teamId: string,
  memberIds: string[],
  kind: NotificationKind,
) {
  if (memberIds.length === 0 || !(kind in OPT_OUT_COLUMNS)) return memberIds;
  const column = OPT_OUT_COLUMNS[kind as keyof typeof OPT_OUT_COLUMNS];
  const rows = await db
    .select({ id: members.id })
    .from(members)
    .where(and(eq(members.teamId, teamId), inIds(members.id, memberIds), eq(column, false)));
  return memberIds.filter((id) => !rows.some((row) => row.id === id));
}

/**
 * Writes one inbox row per person, then pushes to their devices inside `waitUntil`. Nobody is notified of their own action, so
 * pass who did it as `actorId`; scheduled alerts pass `null`. Updates `changed_at` so the bell refreshes on everyone's next
 * poll. The action this reports has already been saved, so a failure here is logged, never passed on to the person who took it.
 */
export async function notify(
  runtime: Runtime,
  { teamId, actorId, memberIds }: { teamId: string; actorId: string | null; memberIds: string[] },
  notice: Notice,
  now = Date.now(),
) {
  const { db } = runtime;
  const wanted = [...new Set(memberIds)].filter((id) => id !== actorId);
  try {
    const recipients = await withoutThoseWhoOptedOut(db, teamId, wanted, notice.kind);
    if (recipients.length === 0) return recipients;
    await db.batch([
      db.update(teams).set({ changedAt: now }).where(eq(teams.id, teamId)),
      // One statement each: a single insert for a whole team would pass D1's limit of 100 bound parameters.
      ...recipients.map((memberId) =>
        db.insert(notifications).values({
          id: ulid(now),
          teamId,
          memberId,
          kind: notice.kind,
          title: notice.title,
          body: notice.body ?? null,
          link: notice.link ?? null,
          createdAt: now,
        }),
      ),
    ]);
    runtime.waitUntil(
      sendPushes(
        db,
        runtime.keys,
        {
          teamId,
          memberIds: recipients,
          message: { title: notice.title, body: notice.body ?? null, link: notice.link ?? null },
        },
        now,
        runtime.fetchFn,
      ).catch((error: Error) => log.error("Couldn't send pushes", { cause: describeError(error) })),
    );
    return recipients;
  } catch (error) {
    log.error("Couldn't write notifications", { cause: describeError(error as Error) });
    return [];
  }
}

/** The same, for every active admin on the team. Finding them can fail too, and that's no reason to fail the action. */
export async function notifyAdmins(
  runtime: Runtime,
  { teamId, actorId, also = [] }: { teamId: string; actorId: string | null; also?: string[] },
  notice: Notice,
  now = Date.now(),
) {
  try {
    const admins = await runtime.db
      .select({ id: members.id })
      .from(members)
      .where(
        and(
          eq(members.teamId, teamId),
          inArray(members.role, ["owner", "admin"]),
          eq(members.status, "active"),
        ),
      );
    return await notify(
      runtime,
      { teamId, actorId, memberIds: [...also, ...admins.map((admin) => admin.id)] },
      notice,
      now,
    );
  } catch (error) {
    log.error("Couldn't find admins to notify", { cause: describeError(error as Error) });
    return [];
  }
}
