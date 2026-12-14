import { describe, expect, it } from "vitest";
import {
  approvalFirstTimeRate,
  formatBlockedFor,
  formatWeekRange,
  weeklyReviewFactsSchema,
} from "../src/weekly-review";

describe("weekly review helpers", () => {
  it("works out the first-time rate from the rows shown", () => {
    expect(approvalFirstTimeRate([])).toBeNull();
    expect(
      approvalFirstTimeRate([
        { count: 3, firstTime: 2 },
        { count: 1, firstTime: 0 },
      ]),
    ).toBe(0.5);
  });

  it("says how long someone was blocked in words", () => {
    expect(formatBlockedFor(0)).toBe("under an hour");
    expect(formatBlockedFor(1)).toBe("1 hour");
    expect(formatBlockedFor(30)).toBe("30 hours");
    expect(formatBlockedFor(72)).toBe("3 days");
  });

  it("names the week, with the year once unless it spans two", () => {
    expect(formatWeekRange("2026-11-30", "2026-12-06")).toBe("30 Nov – 6 Dec 2026");
    expect(formatWeekRange("2026-12-28", "2027-01-03")).toBe("28 Dec 2026 – 3 Jan 2027");
  });

  it("refuses stored facts of an unknown shape", () => {
    expect(weeklyReviewFactsSchema.safeParse({ version: 2 }).success).toBe(false);
  });
});
