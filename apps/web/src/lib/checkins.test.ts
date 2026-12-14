import type { Checkin, TodayResponse } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { blockedPeople, blockedState, checkinSummary } from "./checkins";

const checkin = (memberName: string, extra: Partial<Checkin> = {}): Checkin => ({
  id: `c-${memberName}`,
  memberId: `m-${memberName}`,
  memberName,
  projectId: "p",
  projectName: "Coding Lab",
  day: "2026-06-10",
  done: "x",
  blocked: null,
  next: null,
  isBlocked: false,
  resolvedByName: null,
  resolvedAt: null,
  canResolve: false,
  createdAt: 0,
  updatedAt: null,
  ...extra,
});

const today = (extra: Partial<TodayResponse> = {}): TodayResponse => ({
  day: "2026-06-10",
  timeZone: "Asia/Kolkata",
  expected: 3,
  posted: 2,
  mine: null,
  feed: [],
  missing: [],
  flagged: [],
  ...extra,
});

describe("checkinSummary", () => {
  it("counts who's posted", () => {
    expect(checkinSummary(today())).toBe("2 of 3 posted");
  });

  it("names one blocked person by first name, and counts more", () => {
    const one = today({ feed: [checkin("Ananya Rao", { blocked: "x", isBlocked: true })] });
    expect(checkinSummary(one)).toBe("2 of 3 posted · Ananya is blocked");
    const two = today({
      feed: [
        checkin("Ananya Rao", { blocked: "x", isBlocked: true }),
        checkin("Ravi", { blocked: "y", isBlocked: true }),
      ],
    });
    expect(checkinSummary(two)).toBe("2 of 3 posted · 2 people are blocked");
  });

  it("leaves out a blocker that was resolved or cleared", () => {
    const resolved = today({
      feed: [checkin("Ananya", { blocked: "x", isBlocked: false, resolvedByName: "Owner" })],
    });
    expect(checkinSummary(resolved)).toBe("2 of 3 posted");
  });
});

describe("blockedPeople", () => {
  it("uses the flagged list, with yesterday's, when there is one, naming each person once", () => {
    const body = today({
      flagged: [
        checkin("Ravi", { isBlocked: true, day: "2026-06-09" }),
        checkin("Ravi", { isBlocked: true, id: "c2" }),
      ],
    });
    expect(blockedPeople(body)).toEqual(["Ravi"]);
  });
});

describe("blockedState", () => {
  it.each([
    [{ isBlocked: true, resolvedByName: null }, "blocked", null],
    [{ isBlocked: false, resolvedByName: "Owner" }, "cleared", "Resolved by Owner"],
    [{ isBlocked: false, resolvedByName: null }, "cleared", "No longer blocked"],
  ])("%o", (input, tone, note) => {
    expect(blockedState(input)).toEqual({ tone, note });
  });
});
