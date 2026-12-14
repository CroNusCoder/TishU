import type { MapOverlaysResponse } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { daysUntil, overlayMarks } from "./map-overlays";

const TZ = "Asia/Kolkata";
// 10:00 on Tuesday 15 December 2026 in Kolkata.
const NOW = Date.UTC(2026, 11, 15, 4, 30);
const DAY = 86_400_000;

const data: MapOverlaysResponse = {
  guides: { missing: [{ id: "a", name: "Coding Lab", open: 2 }] },
  ending: [
    {
      memberId: "m1",
      name: "Asha Rao",
      endsOn: NOW + 5 * DAY,
      projects: [
        { id: "a", name: "Coding Lab", open: 1 },
        { id: "b", name: "Electronics", open: 1 },
      ],
    },
    {
      memberId: "m2",
      name: "Bilal Khan",
      endsOn: NOW + 9 * DAY,
      projects: [{ id: "b", name: "Electronics", open: 2 }],
    },
  ],
  workload: {
    people: [{ id: "m1", name: "Asha Rao", open: 4, dueThisWeek: 1 }],
    heavy: [
      { id: "a", name: "Coding Lab", memberId: "m1", personName: "Asha Rao", held: 3, open: 4 },
    ],
  },
  goals: [
    { id: "g1", title: "Launch", status: "at_risk", projects: [{ id: "a", name: "Coding Lab" }] },
    {
      id: "g2",
      title: "Grow",
      status: "on_track",
      projects: [
        { id: "a", name: "Coding Lab" },
        { id: "b", name: "Electronics" },
      ],
    },
  ],
};

describe("overlayMarks", () => {
  it("marks nothing with the overlay off or before the data comes", () => {
    expect(overlayMarks("none", data, NOW, TZ).size).toBe(0);
    expect(overlayMarks("guides", undefined, NOW, TZ).size).toBe(0);
  });

  it("says what each overlay found on each box", () => {
    expect(overlayMarks("guides", data, NOW, TZ).get("a")?.text).toBe("No guide");
    const ending = overlayMarks("ending", data, NOW, TZ);
    expect(ending.get("a")?.text).toBe("Asha: ends in 5 days");
    expect(ending.get("b")?.text).toBe("2 people ending soon");
    expect(overlayMarks("workload", data, NOW, TZ).get("a")?.text).toBe("Asha holds 3 of 4");
    const goals = overlayMarks("goals", data, NOW, TZ);
    expect(goals.get("a")).toEqual({ text: "Launch +1", tone: "bg-warn-soft text-warn" });
    expect(goals.get("b")).toEqual({ text: "Grow", tone: "bg-ok-soft text-ok" });
  });
});

describe("daysUntil", () => {
  it("counts team days, not 24-hour spans", () => {
    expect(daysUntil(NOW, NOW, TZ)).toBe(0);
    // 23:00 tonight in Kolkata is still today; 00:30 tomorrow is tomorrow.
    expect(daysUntil(Date.UTC(2026, 11, 15, 17, 30), NOW, TZ)).toBe(0);
    expect(daysUntil(Date.UTC(2026, 11, 15, 19, 0), NOW, TZ)).toBe(1);
  });
});
