import { describe, expect, it } from "vitest";
import {
  taskKey,
  taskKeySchema,
  addIstDays,
  dueBucket,
  endOfIstDay,
  findMentionIds,
  formatDue,
  formatIstTime,
  formatOverdue,
  formatTimeAgo,
  istDateTime,
  istInputValues,
  nextIstWeekday,
  istDay,
  parseMentions,
  startOfIstDay,
} from "../src/index";

const asha = { id: "a", name: "Asha Rao" };
const sai = { id: "s", name: "Sai Kiran" };
const saiOther = { id: "o", name: "Sai" };
const people = [asha, sai];

describe("@mention parsing", () => {
  it("finds a full name with a space in it", () => {
    expect(findMentionIds("@Sai Kiran please check", people)).toEqual(["s"]);
  });

  it("ignores case", () => {
    expect(findMentionIds("thanks @asha rao", people)).toEqual(["a"]);
  });

  it("accepts a first name when only one person has it", () => {
    expect(findMentionIds("@Asha look", people)).toEqual(["a"]);
  });

  it("prefers the longest name, so a shared first name still resolves", () => {
    expect(findMentionIds("@Sai Kiran", [sai, saiOther])).toEqual(["s"]);
    expect(findMentionIds("@Sai only", [sai, saiOther])).toEqual(["o"]);
  });

  it("doesn't guess when two people share a first name", () => {
    const twins = [
      { id: "1", name: "Asha Rao" },
      { id: "2", name: "Asha Menon" },
    ];
    expect(findMentionIds("@Asha hi", twins)).toEqual([]);
    expect(findMentionIds("@Asha Menon hi", twins)).toEqual(["2"]);
  });

  it("counts a repeated mention once", () => {
    expect(findMentionIds("@Asha and @Asha Rao", people)).toEqual(["a"]);
  });

  it("finds several, next to punctuation", () => {
    expect(findMentionIds("(@Asha), @Sai Kiran!", people)).toEqual(["a", "s"]);
  });

  it("isn't fooled by addresses, longer words or a bare @", () => {
    expect(findMentionIds("mail asha@asha.com", people)).toEqual([]);
    expect(findMentionIds("@Ashabc", people)).toEqual([]);
    expect(findMentionIds("@ and @@", people)).toEqual([]);
    expect(findMentionIds("@Nobody", people)).toEqual([]);
  });

  it("splits text so it can be shown exactly as written", () => {
    expect(parseMentions("Hi @asha rao, see @Nobody", people)).toEqual([
      { text: "Hi " },
      { text: "@asha rao", memberId: "a" },
      { text: ", see @Nobody" },
    ]);
    const body = "x @Asha y @Sai Kiran";
    expect(
      parseMentions(body, people)
        .map((s) => s.text)
        .join(""),
    ).toBe(body);
  });

  it("handles an empty list and an empty comment", () => {
    expect(parseMentions("@Asha", [])).toEqual([{ text: "@Asha" }]);
    expect(parseMentions("", people)).toEqual([]);
  });
});

describe("IST day boundaries", () => {
  it("a day runs from 18:30 UTC the day before", () => {
    expect(startOfIstDay("2026-06-10")).toBe(Date.UTC(2026, 5, 9, 18, 30));
    expect(endOfIstDay("2026-06-10")).toBe(Date.UTC(2026, 5, 10, 18, 29, 59, 999));
  });

  it("adds days across months and years", () => {
    expect(addIstDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addIstDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  // 15:00 IST on 10 June 2026.
  const now = Date.UTC(2026, 5, 10, 9, 30);

  it("23:30 IST is still today, though it's 18:00 UTC", () => {
    const dueAt = Date.UTC(2026, 5, 10, 18, 0);
    expect(istDay(dueAt)).toBe("2026-06-10");
    expect(dueBucket(dueAt, now)).toBe("today");
  });

  it("00:10 IST is tomorrow, though it's the same day in UTC", () => {
    const dueAt = Date.UTC(2026, 5, 10, 18, 40);
    expect(istDay(dueAt)).toBe("2026-06-11");
    expect(dueBucket(dueAt, now)).toBe("week");
  });

  it("anything before now is overdue, even earlier today", () => {
    expect(dueBucket(now - 1, now)).toBe("overdue");
    expect(dueBucket(now, now)).toBe("today");
  });

  it("the week ends on the seventh day after today", () => {
    expect(dueBucket(endOfIstDay("2026-06-17"), now)).toBe("week");
    expect(dueBucket(endOfIstDay("2026-06-17") + 1, now)).toBe("later");
  });
});

describe("deadline wording", () => {
  // Saturday 31 Oct 2026, 15:00 IST.
  const now = Date.UTC(2026, 9, 31, 9, 30);
  const at = (day: string, time: string) => istDateTime(day, time);

  it("names today, yesterday and tomorrow, and dates anything else", () => {
    expect(formatDue(at("2026-10-31", "21:00"), now)).toBe("Today, 9:00 PM");
    expect(formatDue(at("2026-10-30", "18:00"), now)).toBe("Yesterday, 6:00 PM");
    expect(formatDue(at("2026-11-01", "00:10"), now)).toBe("Tomorrow, 12:10 AM");
    expect(formatDue(at("2026-11-02", "11:00"), now)).toBe("Mon 2 Nov, 11:00 AM");
  });

  it("drops :00 when short", () => {
    expect(formatDue(at("2026-11-02", "11:00"), now, { short: true })).toBe("Mon 2 Nov, 11 AM");
    expect(formatIstTime(at("2026-11-02", "11:30"), { short: true })).toBe("11:30 AM");
  });

  it("uses the weekday for the last 6 days and the date before that", () => {
    expect(formatOverdue(at("2026-10-30", "18:00"), now)).toBe("Overdue · Fri 6:00 PM");
    expect(formatOverdue(at("2026-10-25", "18:00"), now)).toBe("Overdue · Sun 6:00 PM");
    expect(formatOverdue(at("2026-10-24", "18:00"), now)).toBe("Overdue · Sat 24 Oct");
  });
});

describe("form values", () => {
  it("reads a date and time as IST, whatever the device's zone", () => {
    expect(istDateTime("2026-10-31", "21:00")).toBe(Date.UTC(2026, 9, 31, 15, 30));
    expect(istDateTime("2026-11-01", "00:10")).toBe(Date.UTC(2026, 9, 31, 18, 40));
  });

  it("round trips", () => {
    expect(istInputValues(istDateTime("2026-11-01", "00:10"))).toEqual({
      day: "2026-11-01",
      time: "00:10",
    });
  });

  it("finds the next Monday, and never today", () => {
    expect(nextIstWeekday("2026-10-31", 1)).toBe("2026-11-02");
    expect(nextIstWeekday("2026-11-02", 1)).toBe("2026-11-09");
    expect(nextIstWeekday("2026-11-01", 0)).toBe("2026-11-08");
  });
});

describe("how long ago", () => {
  const now = Date.UTC(2026, 9, 31, 9, 30);
  const minutes = (count: number) => now - count * 60_000;

  it.each([
    [0, "just now"],
    [1, "1 minute ago"],
    [59, "59 minutes ago"],
    [60, "1 hour ago"],
    [23 * 60, "23 hours ago"],
    [24 * 60, "1 day ago"],
    [6 * 24 * 60, "6 days ago"],
    [7 * 24 * 60, "1 week ago"],
    [29 * 24 * 60, "4 weeks ago"],
    [30 * 24 * 60, "1 Oct 2026"],
  ])("%i minutes back is %s", (back, words) => {
    expect(formatTimeAgo(minutes(back), now)).toBe(words);
  });
});

describe("task keys (step 1.10)", () => {
  it("joins a prefix and number, with TSK for a team that has none", () => {
    expect(taskKey("KOV", 42)).toBe("KOV-42");
    expect(taskKey(null, 7)).toBe("TSK-7");
  });

  it("reads a key in either case and refuses anything else", () => {
    expect(taskKeySchema.parse("kov-42")).toEqual({ prefix: "KOV", number: 42 });
    for (const bad of [
      "KOV-0",
      "KOV-042",
      "K-1",
      "KOVAN-1",
      "KOV-1x",
      "KOV42",
      "01J0000000000000000000000",
    ]) {
      expect(taskKeySchema.safeParse(bad).success).toBe(false);
    }
  });
});
