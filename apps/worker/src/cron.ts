import { and, inArray, isNotNull, isNull, lte, ne } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "./db/client";
import {
  auditLog,
  memberCodes,
  members,
  pairingCodes,
  pushSubscriptions,
  sessions,
} from "./db/schema";

// A cron run gets 10 ms of CPU. Anyone not handled this time is picked up by the next run.
const END_INTERNSHIPS_BATCH = 25;

/** Signs out everyone past their end date. Step 17 schedules this. Returns how many were handled. */
export async function endInternships(db: Db, now: number) {
  const ended = await db
    .select({ id: members.id, teamId: members.teamId })
    .from(members)
    .where(and(isNotNull(members.endsOn), lte(members.endsOn, now), ne(members.status, "revoked")))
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
