import {
  addDays,
  checkinStreak,
  daysBetween,
  readWorkingDays,
  STREAK_LOOKBACK_DAYS,
  STREAK_MAX_GAP_DAYS,
  type Streak,
  type StreakAnchor,
  zonedDay,
} from "@tishu/shared";
import { and, eq, gte, inArray } from "drizzle-orm";
import { inIds } from "../auth/access";
import type { Db } from "../db/client";
import { checkins, members, unavailableDays } from "../db/schema";
import { EXPECTED_ROLES } from "./checkins";
import { sameTeam } from "./query-hints";

type Team = { id: string; timezone: string; workingDays: unknown; streaksOn: boolean };
type Person = { id: string; role: string };

/** The first read covers this many days. Only someone whose streak runs past it costs a second, longer read. */
const FIRST_WINDOW_DAYS = STREAK_MAX_GAP_DAYS + 1;
/** A kept anchor is moved forward once it is this many days old, so the first read keeps reaching it. */
const ANCHOR_REFRESH_DAYS = 7;

/**
 * Step 3.05: check-in streaks for some of a team's members, on the team's today. Only leads and members are counted,
 * since they are the ones expected to check in; anyone else, and everyone when the team turned streaks off, is left
 * out of the map.
 *
 * Reads stay small: the last month's check-ins first. Nobody with none there has a streak (see STREAK_MAX_GAP_DAYS),
 * so their away days are never read. Step 5.09: someone whose streak runs past the month is counted back to their
 * anchor, the streak as it stood on a recent day, kept on their member row; only with no anchor in the month is the
 * rest of the 400 days read, and the anchor is set from that.
 */
export async function streaksFor(db: Db, team: Team, people: Person[], now: number) {
  const streaks = new Map<string, Streak>();
  if (!team.streaksOn) return streaks;
  const expected = people.filter((person) => EXPECTED_ROLES.includes(person.role as never));
  if (expected.length === 0) return streaks;

  const today = zonedDay(now, team.timezone);
  const workingDays = readWorkingDays(team.workingDays);
  const read = (ids: string[], since: string) =>
    db
      .select({ memberId: checkins.memberId, day: checkins.day })
      .from(checkins)
      .where(
        and(
          eq(checkins.teamId, team.id),
          ids.length === 1
            ? eq(checkins.memberId, ids[0] as string)
            : inArray(checkins.memberId, ids),
          gte(checkins.day, since),
        ),
      );
  const group = (rows: { memberId: string; day: string }[]) => {
    const daysOf = new Map<string, Set<string>>();
    for (const row of rows) {
      const days = daysOf.get(row.memberId) ?? new Set<string>();
      days.add(row.day);
      daysOf.set(row.memberId, days);
    }
    return daysOf;
  };

  const windowStart = addDays(today, -(FIRST_WINDOW_DAYS - 1));
  const anchorRows = await db
    .select({ id: members.id, anchor: members.streakAnchor })
    .from(members)
    .where(
      and(
        inIds(
          members.id,
          expected.map((person) => person.id),
        ),
        sameTeam(members.teamId, team.id),
      ),
    );
  // An anchor is only of use inside the month, and never on today, which isn't over.
  const anchors = new Map<string, StreakAnchor>();
  for (const row of anchorRows) {
    if (row.anchor && row.anchor.day >= windowStart && row.anchor.day < today)
      anchors.set(row.id, row.anchor);
  }
  // Someone with an anchor needs only the days since it; anyone else, the month.
  const anchored = expected.filter((person) => anchors.has(person.id));
  const unanchored = expected.filter((person) => !anchors.has(person.id));
  const anchoredFrom = anchored.reduce((from, person) => {
    const day = anchors.get(person.id)?.day ?? today;
    return day < from ? day : from;
  }, today);
  const fromOf = (id: string) => (anchors.has(id) ? anchoredFrom : windowStart);
  const recent = group([
    ...(anchored.length === 0
      ? []
      : await read(
          anchored.map((person) => person.id),
          anchoredFrom,
        )),
    ...(unanchored.length === 0
      ? []
      : await read(
          unanchored.map((person) => person.id),
          windowStart,
        )),
  ]);
  const posting = expected.filter((person) => recent.has(person.id));
  for (const person of expected) {
    if (!recent.has(person.id)) streaks.set(person.id, { days: 0, capped: false });
  }
  if (posting.length === 0) return streaks;

  const since = addDays(today, -STREAK_LOOKBACK_DAYS);
  const ids = posting.map((person) => person.id);
  const away = await db
    .select({
      memberId: unavailableDays.memberId,
      fromDay: unavailableDays.fromDay,
      toDay: unavailableDays.toDay,
    })
    .from(unavailableDays)
    .where(
      and(
        eq(unavailableDays.teamId, team.id),
        ids.length === 1
          ? eq(unavailableDays.memberId, ids[0] as string)
          : inArray(unavailableDays.memberId, ids),
        gte(unavailableDays.toDay, since),
      ),
    );
  const awayOf = (id: string) => away.filter((row) => row.memberId === id);

  const newAnchors: { id: string; anchor: StreakAnchor }[] = [];
  /** Sets the anchor to the last day before today with a check-in, if the kept one is old or missing. */
  const keepAnchor = (
    person: Person,
    checkinDays: Set<string>,
    from: string,
    fullRead: boolean,
  ) => {
    const kept = anchors.get(person.id);
    if (kept && kept.day >= addDays(today, -ANCHOR_REFRESH_DAYS)) return;
    const last = [...checkinDays]
      .filter((day) => day < today)
      .sort()
      .at(-1);
    if (!last || last === kept?.day) return;
    const usable = kept && kept.day >= from && kept.day < last ? kept : null;
    const streak = checkinStreak({
      today: last,
      workingDays,
      checkinDays,
      away: awayOf(person.id),
      lookback: daysBetween(from, last),
      anchor: usable,
    });
    // Ran off the edge of a short read without reaching an anchor: not known, so not kept.
    if (streak.capped && !fullRead && !usable) return;
    newAnchors.push({ id: person.id, anchor: { day: last, ...streak } });
  };

  const longer: Person[] = [];
  for (const person of posting) {
    const checkinDays = recent.get(person.id) ?? new Set<string>();
    const anchor = anchors.get(person.id) ?? null;
    const from = fromOf(person.id);
    const streak = checkinStreak({
      today,
      workingDays,
      checkinDays,
      away: awayOf(person.id),
      lookback: daysBetween(from, today),
      anchor,
    });
    // Ran off the end of what was read without reaching an anchor: it may go further back.
    if (streak.capped && !(anchor && checkinDays.has(anchor.day))) {
      longer.push(person);
      continue;
    }
    streaks.set(person.id, streak);
    keepAnchor(person, checkinDays, from, false);
  }

  if (longer.length > 0) {
    const all = group(
      await read(
        longer.map((person) => person.id),
        since,
      ),
    );
    for (const person of longer) {
      const checkinDays = all.get(person.id) ?? new Set<string>();
      streaks.set(
        person.id,
        checkinStreak({ today, workingDays, checkinDays, away: awayOf(person.id) }),
      );
      keepAnchor(person, checkinDays, since, true);
    }
  }

  if (newAnchors.length > 0) {
    const [first, ...rest] = newAnchors.map(({ id, anchor }) =>
      db
        .update(members)
        .set({ streakAnchor: anchor })
        .where(and(eq(members.id, id), eq(members.teamId, team.id))),
    );
    if (first) await db.batch([first, ...rest]);
  }
  return streaks;
}

/** Step 5.09: forget kept streaks when what they were counted from changes. */
export const clearStreakAnchors = (db: Db, teamId: string, memberId?: string) =>
  db
    .update(members)
    .set({ streakAnchor: null })
    .where(and(eq(members.teamId, teamId), memberId ? eq(members.id, memberId) : undefined));

/** Whether a weekday (Sunday = 0) is one of the team's working days. */
export function isWorkingDay(team: { workingDays: unknown }, weekday: number) {
  return readWorkingDays(team.workingDays).includes(weekday);
}
