import { describe, expect, it } from "vitest";
import {
  awayDays,
  awayOn,
  awayUntil,
  daysBetween,
  listAwayQuerySchema,
  setAwayRequestSchema,
} from "./availability";

const ID = "01J00000000000000000000000";

describe("away days", () => {
  it("finds the stretch that covers a day, ends included", () => {
    const spans = [{ fromDay: "2026-12-10", toDay: "2026-12-12" }];
    expect(awayOn(spans, "2026-12-09")).toBeUndefined();
    expect(awayOn(spans, "2026-12-10")).toBe(spans[0]);
    expect(awayOn(spans, "2026-12-12")).toBe(spans[0]);
    expect(awayOn(spans, "2026-12-13")).toBeUndefined();
  });

  it("joins stretches that touch or overlap for 'away until'", () => {
    const spans = [
      { fromDay: "2026-12-20", toDay: "2026-12-22" },
      { fromDay: "2026-12-10", toDay: "2026-12-12" },
      { fromDay: "2026-12-13", toDay: "2026-12-14" },
      { fromDay: "2026-12-11", toDay: "2026-12-15" },
    ];
    expect(awayUntil(spans, "2026-12-10")).toBe("2026-12-15");
    expect(awayUntil(spans, "2026-12-16")).toBeNull();
    expect(awayUntil(spans, "2026-12-21")).toBe("2026-12-22");
  });

  it("crosses a month and a year end", () => {
    const spans = [
      { fromDay: "2026-12-30", toDay: "2026-12-31" },
      { fromDay: "2027-01-01", toDay: "2027-01-02" },
    ];
    expect(awayUntil(spans, "2026-12-30")).toBe("2027-01-02");
    expect([...awayDays(spans, "2026-12-31", "2027-01-01")]).toEqual(["2026-12-31", "2027-01-01"]);
  });

  it("counts days with both ends included", () => {
    expect(daysBetween("2026-12-10", "2026-12-10")).toBe(1);
    expect(daysBetween("2026-02-27", "2026-03-01")).toBe(3);
  });

  it("accepts a stretch only in order, of real days, up to the limit, with a label", () => {
    const ok = { memberId: ID, fromDay: "2026-12-10", toDay: "2026-12-11", reason: "exams" };
    expect(setAwayRequestSchema.safeParse(ok).success).toBe(true);
    expect(setAwayRequestSchema.safeParse({ ...ok, toDay: "2026-12-09" }).success).toBe(false);
    expect(setAwayRequestSchema.safeParse({ ...ok, fromDay: "2026-02-30" }).success).toBe(false);
    expect(setAwayRequestSchema.safeParse({ ...ok, toDay: "2027-06-01" }).success).toBe(false);
    expect(setAwayRequestSchema.safeParse({ ...ok, reason: "sick, flu" }).success).toBe(false);
    expect(setAwayRequestSchema.safeParse({ ...ok, note: "x" }).success).toBe(false);
  });

  it("lists up to two months at a time", () => {
    expect(listAwayQuerySchema.safeParse({ from: "2026-11-30", to: "2027-01-10" }).success).toBe(
      true,
    );
    expect(listAwayQuerySchema.safeParse({ from: "2026-11-01", to: "2027-01-10" }).success).toBe(
      false,
    );
  });
});
