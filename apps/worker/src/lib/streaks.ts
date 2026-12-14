import {
  addDays,
  checkinStreak,
  readWorkingDays,
  STREAK_LOOKBACK_DAYS,
  STREAK_MAX_GAP_DAYS,
  type Streak,
  zonedDay,
} from "@tishu/shared";
import { and, eq, gte, inArray } from "drizzle-orm";
import type { Db } from "../db/client";
import { checkins, unavailableDays } from "../db/schema";
import { EXPECTED_ROLES } from "./checkins";

type Team = { id: string; timezone: string; workingDays: unknown; streaksOn: boolean };
type Person = { id: string; role: string };

/** The first read covers this many days. Only someone whose streak runs past it costs a second, longer read. */
const FIRST_WINDOW_DAYS = STREAK_MAX_GAP_DAYS + 1;

/**
 * Step 3.05: check-in streaks for some of a team's members, on the team's today. Only leads and members are counted,
 * since they are the ones expected to check in; anyone else, and everyone when the team turned streaks off, is left
 * out of the map.
 *
 * Reads stay small: the last month's check-ins first. Nobody with none there has a streak (see STREAK_MAX_GAP_DAYS),
 * so their away days are never read; only someone whose streak is longer than the month has the rest of the 400 days
 * read.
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

  const recent = group(
    await read(
      expected.map((person) => person.id),
      addDays(today, -(FIRST_WINDOW_DAYS - 1)),
    ),
  );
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

  const longer: Person[] = [];
  for (const person of posting) {
    const streak = checkinStreak({
      today,
      workingDays,
      checkinDays: recent.get(person.id) ?? new Set(),
      away: awayOf(person.id),
      lookback: FIRST_WINDOW_DAYS,
    });
    // Ran off the end of the month read: it may go further back.
    if (streak.capped) longer.push(person);
    else streaks.set(person.id, streak);
  }
  if (longer.length === 0) return streaks;

  const all = group(
    await read(
      longer.map((person) => person.id),
      since,
    ),
  );
  for (const person of longer) {
    streaks.set(
      person.id,
      checkinStreak({
        today,
        workingDays,
        checkinDays: all.get(person.id) ?? new Set(),
        away: awayOf(person.id),
      }),
    );
  }
  return streaks;
}

/** Whether a weekday (Sunday = 0) is one of the team's working days. */
export function isWorkingDay(team: { workingDays: unknown }, weekday: number) {
  return readWorkingDays(team.workingDays).includes(weekday);
}
