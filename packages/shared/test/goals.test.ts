import { describe, expect, it } from "vitest";
import {
  addQuarters,
  formatGoalChange,
  formatQuarter,
  goalPercent,
  quarterDays,
  quarterOf,
  quarterOfDay,
  quarterSpan,
  saveGoalRequestSchema,
} from "../src/goals";

const KOLKATA = "Asia/Kolkata";
const LA = "America/Los_Angeles";

describe("quarters", () => {
  it("names the quarter of a day", () => {
    expect(quarterOfDay("2026-01-01")).toBe("2026-Q1");
    expect(quarterOfDay("2026-03-31")).toBe("2026-Q1");
    expect(quarterOfDay("2026-04-01")).toBe("2026-Q2");
    expect(quarterOfDay("2026-12-31")).toBe("2026-Q4");
  });

  it("gives first and last days, leap years included", () => {
    expect(quarterDays("2028-Q1")).toEqual({ first: "2028-01-01", last: "2028-03-31" });
    expect(quarterDays("2026-Q2")).toEqual({ first: "2026-04-01", last: "2026-06-30" });
    expect(quarterDays("2026-Q3")).toEqual({ first: "2026-07-01", last: "2026-09-30" });
  });

  it("starts and ends a quarter at the team's midnight", () => {
    const kolkata = quarterSpan("2026-Q2", KOLKATA);
    expect(kolkata.start).toBe(Date.UTC(2026, 2, 31, 18, 30));
    expect(kolkata.end).toBe(Date.UTC(2026, 5, 30, 18, 30) - 1);
    // Los Angeles is on daylight time in both April and June.
    const la = quarterSpan("2026-Q2", LA);
    expect(la.start).toBe(Date.UTC(2026, 3, 1, 7));
    expect(la.end).toBe(Date.UTC(2026, 6, 1, 7) - 1);
    // Q1 starts in winter time and ends in summer time.
    const winter = quarterSpan("2026-Q1", LA);
    expect(winter.start).toBe(Date.UTC(2026, 0, 1, 8));
    expect(winter.end).toBe(Date.UTC(2026, 3, 1, 7) - 1);
  });

  it("puts an instant in the team's quarter, not UTC's", () => {
    // 31 March 23:59 in Kolkata is 18:29 UTC: still Q1.
    expect(quarterOf(Date.UTC(2026, 2, 31, 18, 29), KOLKATA)).toBe("2026-Q1");
    expect(quarterOf(Date.UTC(2026, 2, 31, 18, 30), KOLKATA)).toBe("2026-Q2");
    // 1 April 02:00 UTC is still 31 March in Los Angeles.
    expect(quarterOf(Date.UTC(2026, 3, 1, 2), LA)).toBe("2026-Q1");
    expect(quarterOf(Date.UTC(2026, 3, 1, 2), KOLKATA)).toBe("2026-Q2");
  });

  it("steps across years", () => {
    expect(addQuarters("2026-Q4", 1)).toBe("2027-Q1");
    expect(addQuarters("2027-Q1", -1)).toBe("2026-Q4");
    expect(addQuarters("2026-Q2", -6)).toBe("2024-Q4");
    expect(formatQuarter("2026-Q4")).toBe("Oct to Dec 2026");
  });
});

describe("goal progress", () => {
  it("counts approved tasks in tasks mode", () => {
    expect(goalPercent("tasks", null, 3, 8)).toBe(38);
    expect(goalPercent("tasks", 90, 0, 4)).toBe(0);
    expect(goalPercent("tasks", null, 0, 0)).toBeNull();
  });

  it("uses the set percent in manual mode", () => {
    expect(goalPercent("manual", 40, 3, 8)).toBe(40);
    expect(goalPercent("manual", null, 0, 0)).toBe(0);
  });

  it("words the change", () => {
    expect(formatGoalChange(null)).toBeNull();
    expect(formatGoalChange(0)).toBe("No change since last week");
    expect(formatGoalChange(8)).toBe("+8 since last week");
    expect(formatGoalChange(-5)).toBe("−5 since last week");
  });
});

describe("saving a goal", () => {
  const base = { title: "Ship the beta", quarter: "2026-Q4" };

  it("needs a branch in tasks mode and a percent in manual mode", () => {
    expect(saveGoalRequestSchema.safeParse({ ...base, progressMode: "tasks" }).success).toBe(false);
    expect(saveGoalRequestSchema.safeParse({ ...base, progressMode: "manual" }).success).toBe(
      false,
    );
    expect(
      saveGoalRequestSchema.safeParse({ ...base, progressMode: "manual", manualPercent: 20 })
        .success,
    ).toBe(true);
  });

  it("refuses bad quarters, repeats and unknown fields", () => {
    const manual = { ...base, progressMode: "manual", manualPercent: 0 };
    expect(saveGoalRequestSchema.safeParse({ ...manual, quarter: "2026-Q5" }).success).toBe(false);
    expect(saveGoalRequestSchema.safeParse({ ...manual, quarter: "26-Q1" }).success).toBe(false);
    expect(saveGoalRequestSchema.safeParse({ ...manual, teamId: "x" }).success).toBe(false);
    const id = "01JABCDEFGHJKMNPQRSTVWXYZ0";
    expect(
      saveGoalRequestSchema.safeParse({ ...base, progressMode: "tasks", projectIds: [id, id] })
        .success,
    ).toBe(false);
  });
});
