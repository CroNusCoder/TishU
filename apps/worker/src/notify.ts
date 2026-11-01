import type { NotificationKind } from "@tishu/shared";
import { eq } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "./db/client";
import { notifications, teams } from "./db/schema";
import { describeError } from "./lib/http";

export type Notice = {
  kind: NotificationKind;
  title: string;
  body?: string | null;
  link?: string | null;
};

/** A short piece of someone's words for a notification. */
export const snippet = (text: string, length = 120) =>
  text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text;

/**
 * Writes one inbox row per person. Nobody is notified of their own action, so pass who did it as `actorId`; scheduled
 * alerts pass `null`. Updates `changed_at` so the bell refreshes on everyone's next poll. The action this reports has
 * already been saved, so a failure here is logged, never passed on to the person who took it.
 */
export async function notify(
  db: Db,
  { teamId, actorId, memberIds }: { teamId: string; actorId: string | null; memberIds: string[] },
  notice: Notice,
  now = Date.now(),
) {
  const recipients = [...new Set(memberIds)].filter((id) => id !== actorId);
  if (recipients.length === 0) return recipients;
  try {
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
  } catch (error) {
    console.error("Couldn't write notifications:", describeError(error as Error));
  }
  return recipients;
}
