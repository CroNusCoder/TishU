import { describe, expect, it } from "vitest";
import {
  checkinStreak,
  formatStreak,
  formatWorkingDays,
  readWorkingDays,
  shippedNoteLine,
  STREAK_LOOKBACK_DAYS,
  STREAK_MAX_GAP_DAYS,
  updateRhythmRequestSchema,
} from "../src/rhythm";
import { addDays } from "../src/timezone";

// 2026-12-14 is a Monday.
const MON = "2026-12-14";
const WEEKDAYS = [1, 2, 3, 4, 5];

function streak(
  today: string,
  days: string[],
  options: {
    away?: { fromDay: string; toDay: string }[];
    workingDays?: number[];
  } = {},
) {
  return checkinStreak({
    today,
    workingDays: options.workingDays ?? WEEKDAYS,
    checkinDays: new Set(days),
    away: options.away ?? [],
  });
}

describe("checkinStreak", () => {
  it("counts working days in a row, today included once posted", () => {
    // Wed 9, Thu 10, Fri 11, Mon 14.
    expect(streak(MON, ["2026-12-09", "2026-12-10", "2026-12-11", MON])).toEqual({
      days: 4,
      capped: false,
    });
  });

  it("doesn't end because today has no check-in yet", () => {
    expect(streak(MON, ["2026-12-10", "2026-12-11"])).toEqual({ days: 2, capped: false });
  });

  it("skips the weekend: it neither breaks nor extends", () => {
    // Friday then Monday, nothing on Saturday or Sunday.
    expect(streak(MON, ["2026-12-11", MON]).days).toBe(2);
    // A check-in on Saturday adds nothing.
    expect(streak(MON, ["2026-12-11", "2026-12-12", MON]).days).toBe(2);
  });

  it("ends at a missed working day", () => {
    // Thursday missed.
    expect(streak(MON, ["2026-12-09", "2026-12-11", MON]).days).toBe(2);
    // Yesterday's working day (Friday) missed, so today's check-in starts again at 1.
    expect(streak(MON, ["2026-12-10", MON]).days).toBe(1);
    expect(streak(MON, ["2026-12-10"]).days).toBe(0);
  });

  it("skips away days: they neither break nor extend", () => {
    const away = [{ fromDay: "2026-12-09", toDay: "2026-12-10" }];
    expect(streak(MON, ["2026-12-08", "2026-12-11", MON], { away }).days).toBe(3);
    // A check-in posted while away adds nothing.
    expect(streak(MON, ["2026-12-08", "2026-12-09", "2026-12-11", MON], { away }).days).toBe(3);
    // Away today, without a check-in: the streak stands.
    expect(streak(MON, ["2026-12-11"], { away: [{ fromDay: MON, toDay: MON }] }).days).toBe(1);
  });

  it("follows the team's own working days", () => {
    // Sunday to Thursday: Friday and Saturday are off.
    const workingDays = [0, 1, 2, 3, 4];
    expect(streak(MON, ["2026-12-10", "2026-12-13", MON], { workingDays }).days).toBe(3);
    // On a Monday-to-Friday team the same days break at Friday.
    expect(streak(MON, ["2026-12-10", "2026-12-13", MON]).days).toBe(1);
  });

  it("ends after more than a month with no check-in, even when every day was away", () => {
    const away = (days: number) => [{ fromDay: addDays(MON, -days), toDay: addDays(MON, -1) }];
    // Away for exactly the gap: the Friday before still counts.
    const fri = addDays(MON, -(STREAK_MAX_GAP_DAYS + 1));
    expect(streak(MON, [fri, MON], { away: away(STREAK_MAX_GAP_DAYS) }).days).toBe(2);
    // One day longer, and it starts again.
    const before = addDays(MON, -(STREAK_MAX_GAP_DAYS + 2));
    expect(streak(MON, [before, MON], { away: away(STREAK_MAX_GAP_DAYS + 1) }).days).toBe(1);
  });

  it("says capped when it runs past the days it was given", () => {
    const every = Array.from({ length: 40 }, (_, i) => addDays(MON, -i));
    const workingDays = [0, 1, 2, 3, 4, 5, 6];
    expect(
      checkinStreak({
        today: MON,
        workingDays,
        checkinDays: new Set(every),
        away: [],
        lookback: 32,
      }),
    ).toEqual({ days: 32, capped: true });
    expect(streak(MON, every, { workingDays })).toEqual({ days: 40, capped: false });
  });

  it("is capped after the lookback", () => {
    const every = Array.from({ length: STREAK_LOOKBACK_DAYS + 10 }, (_, i) => addDays(MON, -i));
    const result = streak(MON, every, { workingDays: [0, 1, 2, 3, 4, 5, 6] });
    expect(result).toEqual({ days: STREAK_LOOKBACK_DAYS, capped: true });
    expect(formatStreak(result)).toBe(`${STREAK_LOOKBACK_DAYS}+ days in a row`);
  });

  it("stops at an anchor and adds the streak that stood there, with the same result as the full count", () => {
    // Every weekday for 20 weeks up to and including Monday the 14th.
    const days: string[] = [];
    for (let day = MON; days.length < 100; day = addDays(day, -1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (weekday >= 1 && weekday <= 5) days.push(day);
    }
    const full = streak(MON, days);
    const anchorDay = "2026-12-04";
    const atAnchor = streak(anchorDay, days);
    const anchored = checkinStreak({
      today: MON,
      workingDays: WEEKDAYS,
      // Only the days after the anchor and the anchor itself: the rest is what the anchor saves reading.
      checkinDays: new Set(days.filter((day) => day >= anchorDay)),
      away: [],
      lookback: 15,
      anchor: { day: anchorDay, ...atAnchor },
    });
    expect(anchored).toEqual(full);
    expect(full).toEqual({ days: 100, capped: false });
  });

  it("ignores an anchor on a day with no check-in, and one on today", () => {
    const anchor = { day: "2026-12-11", days: 50, capped: false };
    expect(
      checkinStreak({
        today: MON,
        workingDays: WEEKDAYS,
        checkinDays: new Set([MON]),
        away: [],
        anchor,
      }),
    ).toEqual({ days: 1, capped: false });
    expect(
      checkinStreak({
        today: MON,
        workingDays: WEEKDAYS,
        checkinDays: new Set([MON]),
        away: [],
        anchor: { ...anchor, day: MON },
      }),
    ).toEqual({ days: 1, capped: false });
  });
});

describe("formatting", () => {
  it("says the streak", () => {
    expect(formatStreak({ days: 1, capped: false })).toBe("1 day in a row");
    expect(formatStreak({ days: 5, capped: false })).toBe("5 days in a row");
  });

  it("says the working days", () => {
    expect(formatWorkingDays([1, 2, 3, 4, 5])).toBe("Mon to Fri");
    expect(formatWorkingDays([0, 1, 2, 3, 4])).toBe("Sun to Thu");
    expect(formatWorkingDays([1, 3, 5])).toBe("Mon, Wed and Fri");
    expect(formatWorkingDays([0, 1, 2, 3, 4, 5, 6])).toBe("Every day");
    expect(formatWorkingDays([6, 0])).toBe("Sat and Sun");
  });

  it("makes one plain line from a note", () => {
    expect(shippedNoteLine("\n\n## Fixed the **login** bug\nMore here")).toBe(
      "Fixed the login bug",
    );
    expect(shippedNoteLine("- See [the PR](https://example.com/1)")).toBe("See the PR");
    expect(shippedNoteLine("   ")).toBeNull();
    const long = shippedNoteLine("a".repeat(300));
    expect(long).toHaveLength(140);
    expect(long?.endsWith("…")).toBe(true);
  });
});

describe("settings", () => {
  it("takes a set of working days, sorted", () => {
    expect(updateRhythmRequestSchema.parse({ workingDays: [5, 1, 3] })).toEqual({
      workingDays: [1, 3, 5],
    });
    expect(updateRhythmRequestSchema.safeParse({ workingDays: [] }).success).toBe(false);
    expect(updateRhythmRequestSchema.safeParse({ workingDays: [1, 1] }).success).toBe(false);
    expect(updateRhythmRequestSchema.safeParse({ workingDays: [7] }).success).toBe(false);
    expect(updateRhythmRequestSchema.safeParse({}).success).toBe(false);
    expect(updateRhythmRequestSchema.safeParse({ streaksOn: false, other: 1 }).success).toBe(false);
  });

  it("reads a broken stored value as Monday to Friday", () => {
    expect(readWorkingDays(null)).toEqual([1, 2, 3, 4, 5]);
    expect(readWorkingDays([])).toEqual([1, 2, 3, 4, 5]);
    expect(readWorkingDays([0, 6])).toEqual([0, 6]);
  });
});
