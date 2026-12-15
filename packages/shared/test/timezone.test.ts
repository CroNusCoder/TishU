import { describe, expect, it } from "vitest";
import {
  formatZonedDay,
  addDays,
  dueBucketIn,
  formatDueIn,
  formatOverdueIn,
  formatZonedDateTime,
  istDateTime,
  istInputValues,
  nextIstWeekday,
  nextWeekday,
  weekdayOf,
  zoneLabel,
  zonedDateTime,
  nextWeeklyIn,
  zonedInputValues,
  homeWeekEnd,
  endOfIstDay,
  isTimeZone,
  istDay,
  slugFromName,
  startOfIstDay,
  taskPrefixFromSlug,
  thisMonthIn,
  thisWeekIn,
  todayIn,
  zonedDay,
  zonedDaySpan,
} from "../src/index";

const at = (iso: string) => new Date(iso).getTime();
const HOUR = 60 * 60 * 1000;
const length = (span: { start: number; end: number }) => (span.end + 1 - span.start) / HOUR;

describe("Asia/Kolkata", () => {
  // 01:30 IST on Saturday 21 Nov 2026.
  const now = at("2026-11-20T20:00:00Z");

  it("today starts and ends at IST midnight", () => {
    expect(todayIn("Asia/Kolkata", now)).toEqual({
      start: at("2026-11-20T18:30:00Z"),
      end: at("2026-11-21T18:29:59.999Z"),
    });
  });

  it("this week runs Monday to Sunday", () => {
    expect(thisWeekIn("Asia/Kolkata", now)).toEqual({
      start: at("2026-11-15T18:30:00Z"),
      end: at("2026-11-22T18:29:59.999Z"),
    });
  });

  it("agrees with the fixed-offset IST helpers", () => {
    for (const iso of [
      "2026-01-01T00:00:00Z",
      "2026-03-08T18:29:59.999Z",
      "2026-03-08T18:30:00Z",
    ]) {
      const day = istDay(at(iso));
      expect(zonedDay(at(iso), "Asia/Kolkata")).toBe(day);
      expect(todayIn("Asia/Kolkata", at(iso))).toEqual({
        start: startOfIstDay(day),
        end: endOfIstDay(day),
      });
    }
  });
});

describe("UTC", () => {
  const now = at("2026-11-20T23:59:59.999Z");

  it("today is the UTC date", () => {
    expect(todayIn("UTC", now)).toEqual({
      start: at("2026-11-20T00:00:00Z"),
      end: at("2026-11-20T23:59:59.999Z"),
    });
  });

  it("this week runs Monday to Sunday", () => {
    expect(thisWeekIn("UTC", now)).toEqual({
      start: at("2026-11-16T00:00:00Z"),
      end: at("2026-11-22T23:59:59.999Z"),
    });
  });
});

describe("America/New_York across daylight saving", () => {
  const zone = "America/New_York";

  it("the day clocks go forward is 23 hours", () => {
    const day = zonedDaySpan("2026-03-08", zone);
    expect(day).toEqual({ start: at("2026-03-08T05:00:00Z"), end: at("2026-03-09T03:59:59.999Z") });
    expect(length(day)).toBe(23);
  });

  it("the day clocks go back is 25 hours", () => {
    const day = zonedDaySpan("2026-11-01", zone);
    expect(day).toEqual({ start: at("2026-11-01T04:00:00Z"), end: at("2026-11-02T04:59:59.999Z") });
    expect(length(day)).toBe(25);
  });

  it("the weeks holding those days are 167 and 169 hours", () => {
    const spring = thisWeekIn(zone, at("2026-03-04T12:00:00Z"));
    expect(spring).toEqual({
      start: at("2026-03-02T05:00:00Z"),
      end: at("2026-03-09T03:59:59.999Z"),
    });
    expect(length(spring)).toBe(167);
    const autumn = thisWeekIn(zone, at("2026-10-28T12:00:00Z"));
    expect(autumn).toEqual({
      start: at("2026-10-26T04:00:00Z"),
      end: at("2026-11-02T04:59:59.999Z"),
    });
    expect(length(autumn)).toBe(169);
  });

  it("23:30 local belongs to that day, on both sides of a change", () => {
    // 23:30 EDT on 8 March and 23:30 EST on 1 November.
    expect(todayIn(zone, at("2026-03-09T03:30:00Z")).start).toBe(at("2026-03-08T05:00:00Z"));
    expect(todayIn(zone, at("2026-11-02T04:30:00Z")).start).toBe(at("2026-11-01T04:00:00Z"));
  });

  it("both passes through the repeated hour are the same day", () => {
    expect(zonedDay(at("2026-11-01T05:30:00Z"), zone)).toBe("2026-11-01");
    expect(zonedDay(at("2026-11-01T06:30:00Z"), zone)).toBe("2026-11-01");
  });
});

describe("every day of 2026", () => {
  // Santiago, Havana and Beirut move their clocks forward at midnight, so some of their days don't start at 00:00.
  const zones = [
    "Asia/Kolkata",
    "UTC",
    "America/New_York",
    "America/Santiago",
    "America/Havana",
    "Asia/Beirut",
    "Australia/Lord_Howe",
  ];
  const days: string[] = [];
  for (
    let d = new Date("2026-01-01T00:00:00Z");
    d.getUTCFullYear() === 2026;
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    days.push(d.toISOString().slice(0, 10));
  }

  it("starts at the day's first instant and ends where the next day starts", () => {
    let lateStarts = 0;
    for (const zone of zones) {
      let previous = zonedDaySpan("2025-12-31", zone);
      for (const day of days) {
        const span = zonedDaySpan(day, zone);
        expect(zonedDay(span.start, zone)).toBe(day);
        expect(zonedDay(span.end, zone)).toBe(day);
        expect(span.start).toBe(previous.end + 1);
        if (span.start !== at(`${day}T00:00:00Z`) - offset(span.start, zone)) lateStarts++;
        previous = span;
      }
    }
    expect(lateStarts).toBeGreaterThan(0);
  });
});

/** The zone's offset from UTC at an instant, read from Intl independently of the code under test. */
function offset(ms: number, zone: string) {
  const text = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
    .formatToParts(ms)
    .find((p) => p.type === "timeZoneName")?.value;
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(text ?? "");
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return (match[1] === "-" ? -1 : 1) * minutes * 60 * 1000;
}

describe("timezone names", () => {
  it("accepts IANA names and refuses anything else", () => {
    expect(isTimeZone("Asia/Kolkata")).toBe(true);
    expect(isTimeZone("America/New_York")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isTimeZone("not a zone")).toBe(false);
  });

  it("throws instead of guessing", () => {
    expect(() => todayIn("Mars/Olympus_Mons", 0)).toThrow(RangeError);
    expect(() => zonedDaySpan("2026-02-30", "UTC")).toThrow(/Not a date/);
  });
});

describe("team slug and task prefix", () => {
  it("makes a slug from a name", () => {
    expect(slugFromName("Kovaan")).toBe("kovaan");
    expect(slugFromName("  Kovaan Labs & Co. ")).toBe("kovaan-labs-co");
    expect(slugFromName("Café Résumé")).toBe("cafe-resume");
    expect(slugFromName("!!!")).toBe("team");
    const long = slugFromName("a very long team name that goes on and on and on forever");
    expect(long.length).toBeLessThanOrEqual(40);
    expect(long.endsWith("-")).toBe(false);
  });

  it("takes the slug's first three letters as capitals", () => {
    expect(taskPrefixFromSlug("kovaan")).toBe("KOV");
    expect(taskPrefixFromSlug("ai")).toBe("AI");
    expect(taskPrefixFromSlug("42-labs")).toBe("LAB");
    expect(taskPrefixFromSlug("x1")).toBe("TSK");
  });
});

describe("Home's days in the team's timezone (step 1.10)", () => {
  it("addDays moves across months and years", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("puts 23:30 local on today, wherever UTC is, for two zones", () => {
    const nyNow = Date.UTC(2026, 5, 10, 14, 0); // 10:00 New York
    expect(dueBucketIn(Date.UTC(2026, 5, 11, 3, 30), nyNow, "America/New_York")).toBe("today");
    const kolkataNow = Date.UTC(2026, 5, 10, 4, 30); // 10:00 Kolkata
    expect(dueBucketIn(Date.UTC(2026, 5, 10, 18, 0), kolkataNow, "Asia/Kolkata")).toBe("today");
    expect(dueBucketIn(Date.UTC(2026, 5, 10, 18, 31), kolkataNow, "Asia/Kolkata")).toBe("week");
  });

  it("overdue before now, later after the 7th day", () => {
    const now = Date.UTC(2026, 5, 10, 4, 30);
    expect(dueBucketIn(now - 1, now, "Asia/Kolkata")).toBe("overdue");
    expect(homeWeekEnd(now, "Asia/Kolkata")).toBe(Date.UTC(2026, 5, 17, 18, 29, 59, 999));
    expect(dueBucketIn(homeWeekEnd(now, "Asia/Kolkata") + 1, now, "Asia/Kolkata")).toBe("later");
  });
});

describe("form dates in the team's timezone (step 1.11)", () => {
  it("matches the IST helpers for Kolkata", () => {
    for (const [day, time] of [
      ["2026-12-14", "21:00"],
      ["2027-01-01", "00:00"],
      ["2026-02-28", "23:59"],
    ] as const) {
      const ms = zonedDateTime(day, time, "Asia/Kolkata");
      expect(ms).toBe(istDateTime(day, time));
      expect(zonedInputValues(ms, "Asia/Kolkata")).toEqual(istInputValues(ms));
    }
  });

  it("reads a New York form in New York, in winter and in summer", () => {
    expect(zonedDateTime("2026-01-15", "21:00", "America/New_York")).toBe(
      Date.UTC(2026, 0, 16, 2, 0),
    );
    expect(zonedDateTime("2026-07-15", "21:00", "America/New_York")).toBe(
      Date.UTC(2026, 6, 16, 1, 0),
    );
    expect(zonedInputValues(Date.UTC(2026, 6, 16, 1, 0), "America/New_York")).toEqual({
      day: "2026-07-15",
      time: "21:00",
    });
  });

  it("handles the nights clocks change", () => {
    // 8 Mar 2026: New York skips 02:00 to 03:00. 02:30 doesn't exist and reads as 03:30.
    expect(zonedDateTime("2026-03-08", "02:30", "America/New_York")).toBe(
      Date.UTC(2026, 2, 8, 7, 30),
    );
    expect(zonedDateTime("2026-03-08", "03:30", "America/New_York")).toBe(
      Date.UTC(2026, 2, 8, 7, 30),
    );
    // 1 Nov 2026: 01:30 happens twice; the first is taken.
    expect(zonedDateTime("2026-11-01", "01:30", "America/New_York")).toBe(
      Date.UTC(2026, 10, 1, 5, 30),
    );
    // A zone ahead of UTC that changes clocks.
    expect(zonedDateTime("2026-07-01", "09:00", "Europe/London")).toBe(Date.UTC(2026, 6, 1, 8, 0));
  });

  it("refuses a time that isn't one", () => {
    expect(() => zonedDateTime("2026-01-01", "24:00", "Asia/Kolkata")).toThrow();
    expect(() => zonedDateTime("2026-02-30", "10:00", "Asia/Kolkata")).toThrow();
  });

  it("finds weekdays the way the IST helpers do", () => {
    expect(weekdayOf("2026-12-14")).toBe(1);
    for (const day of ["2026-12-14", "2026-12-13", "2026-12-19"]) {
      expect(nextWeekday(day, 1)).toBe(nextIstWeekday(day, 1));
    }
    expect(nextWeekday("2026-12-14", 1)).toBe("2026-12-21");
  });

  it("writes deadlines in the team's zone", () => {
    const now = Date.UTC(2026, 5, 10, 14, 0); // 10:00 New York, 19:30 Kolkata
    const due = Date.UTC(2026, 5, 11, 1, 0); // 21:00 New York on the 10th, 06:30 Kolkata on the 11th
    expect(formatDueIn(due, now, "America/New_York")).toBe("Today, 9:00 PM");
    expect(formatDueIn(due, now, "Asia/Kolkata")).toBe("Tomorrow, 6:30 AM");
    expect(formatZonedDateTime(due, "America/New_York")).toBe("Wed 10 Jun, 9:00 PM");
    expect(formatOverdueIn(now - 60_000, now, "America/New_York", { short: true })).toBe(
      "Overdue · Wed 9:59 AM",
    );
  });

  it("labels zones briefly", () => {
    expect(zoneLabel("Asia/Kolkata", 0)).toBe("IST");
    expect(zoneLabel("America/New_York", Date.UTC(2026, 0, 1))).toBe("EST");
  });
});

describe("nextWeeklyIn", () => {
  // Monday 7 December 2026, 10:00 in Kolkata.
  const monday = Date.UTC(2026, 11, 7, 4, 30);

  it("finds this week's day when it's still ahead", () => {
    expect(nextWeeklyIn(monday, 5, "18:00", "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 11, 12, 30));
  });

  it("moves to next week once today's time has passed", () => {
    expect(nextWeeklyIn(monday, 1, "09:00", "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 14, 3, 30));
    expect(nextWeeklyIn(monday, 1, "10:00", "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 14, 4, 30));
    expect(nextWeeklyIn(monday, 1, "10:01", "Asia/Kolkata")).toBe(Date.UTC(2026, 11, 7, 4, 31));
  });

  it("uses the team's own clock, not IST", () => {
    // Still Sunday 23:30 in New York when it's Monday morning in Kolkata.
    expect(nextWeeklyIn(monday, 0, "23:45", "America/New_York")).toBe(Date.UTC(2026, 11, 7, 4, 45));
    expect(nextWeeklyIn(monday, 0, "21:00", "America/New_York")).toBe(Date.UTC(2026, 11, 14, 2, 0));
  });

  it("keeps the local time across a clock change, week after week", () => {
    const zone = "America/New_York";
    let at = Date.UTC(2026, 9, 20, 12, 0);
    const runs: string[] = [];
    for (let week = 0; week < 3; week += 1) {
      at = nextWeeklyIn(at, 5, "18:00", zone);
      runs.push(new Date(at).toISOString());
    }
    // Clocks go back on 1 November: 18:00 is 22:00 UTC before and 23:00 UTC after.
    expect(runs).toEqual([
      "2026-10-23T22:00:00.000Z",
      "2026-10-30T22:00:00.000Z",
      "2026-11-06T23:00:00.000Z",
    ]);
  });
});

describe("thisMonthIn", () => {
  it("runs from IST midnight on the 1st to the last instant of the month", () => {
    // 01:30 IST on 1 Dec 2026 is still 30 Nov in UTC.
    expect(thisMonthIn("Asia/Kolkata", at("2026-11-30T20:00:00Z"))).toEqual({
      start: at("2026-11-30T18:30:00Z"),
      end: at("2026-12-31T18:29:59.999Z"),
    });
  });

  it("crosses a year in UTC", () => {
    expect(thisMonthIn("UTC", at("2026-12-31T23:59:59.999Z"))).toEqual({
      start: at("2026-12-01T00:00:00Z"),
      end: at("2026-12-31T23:59:59.999Z"),
    });
  });

  it("follows a daylight-saving change inside the month", () => {
    const march = thisMonthIn("America/New_York", at("2026-03-20T12:00:00Z"));
    expect(march.start).toBe(at("2026-03-01T05:00:00Z"));
    expect(march.end).toBe(at("2026-04-01T03:59:59.999Z"));
  });
});

describe("a plain day in the team's timezone (step 5.02)", () => {
  it("reads the same instant as different days either side of the world", () => {
    const instant = Date.UTC(2027, 0, 31, 20, 0);
    expect(formatZonedDay(instant, "Asia/Kolkata")).toBe("1 Feb 2027");
    expect(formatZonedDay(instant, "America/New_York")).toBe("31 Jan 2027");
  });
});
