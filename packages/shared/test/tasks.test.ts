import { describe, expect, it } from "vitest";
import {
  addIstDays,
  dueBucket,
  endOfIstDay,
  findMentionIds,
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
