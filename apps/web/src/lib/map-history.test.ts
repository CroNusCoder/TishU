import type { HistoryNode, ProjectNode } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import {
  changesText,
  compareMarks,
  dayLabel,
  sliderDays,
  treeOnDay,
  weekChanges,
} from "./map-history";

const box = (id: string, children: ProjectNode[] = []): ProjectNode => ({
  id,
  parentId: null,
  name: id,
  status: "live",
  sort: 0,
  open: 9,
  overdue: 9,
  done: 9,
  people: [],
  ownerMemberId: null,
  ownerName: null,
  health: { level: "green", reason: { kind: "on_track", open: 9 }, from: null },
  nextDueAt: null,
  toReview: 0,
  onePersonOnly: false,
  canContribute: true,
  canManage: false,
  children,
});

const past = (
  id: string,
  level: "grey" | "green" | "amber" | "red",
  existed = true,
): HistoryNode => ({
  id,
  existed,
  open: 1,
  overdue: level === "red" ? 1 : 0,
  done: 2,
  health:
    level === "red"
      ? { level, reason: { kind: "long_overdue", count: 1 }, from: null }
      : { level: "grey", reason: { kind: "nothing_open" }, from: null },
});

describe("sliderDays", () => {
  it("runs from the oldest snapshot to today", () => {
    expect(sliderDays("2026-12-12", "2026-12-15")).toEqual([
      "2026-12-12",
      "2026-12-13",
      "2026-12-14",
      "2026-12-15",
    ]);
  });

  it("is just today with no snapshots yet", () => {
    expect(sliderDays(null, "2026-12-15")).toEqual(["2026-12-15"]);
  });

  it("never reaches back more than 180 days", () => {
    const days = sliderDays("2025-01-01", "2026-12-15");
    expect(days).toHaveLength(181);
    expect(days[0]).toBe("2026-06-18");
  });
});

describe("treeOnDay", () => {
  it("puts the day's numbers on today's tree and marks projects that weren't there", () => {
    const roots = treeOnDay(
      [box("labs", [box("coding"), box("new")])],
      [past("labs", "grey"), past("coding", "red")],
    );
    const [labs] = roots;
    expect(labs).toMatchObject({ open: 1, overdue: 0, done: 2, missing: false });
    expect(labs?.children[0]).toMatchObject({ overdue: 1, missing: false });
    expect(labs?.children[0]?.health.level).toBe("red");
    expect(labs?.children[1]).toMatchObject({ open: 0, done: 0, missing: true });
    expect(labs?.children[1]?.health.level).toBe("grey");
  });
});

describe("comparing with last week", () => {
  const shown = treeOnDay(
    [box("labs", [box("coding")])],
    [past("labs", "grey"), past("coding", "red")],
  );

  it("marks what got worse or better", () => {
    const changes = weekChanges(shown, [past("labs", "red"), past("coding", "grey")]);
    expect(changes.worse.map((c) => c.id)).toEqual(["coding"]);
    expect(changes.better.map((c) => c.id)).toEqual(["labs"]);
    const marks = compareMarks(changes);
    expect(marks.get("coding")?.text).toBe("Worse than a week before");
    expect(marks.get("labs")?.text).toBe("Better than a week before");
  });

  it("says it in one line", () => {
    const changes = weekChanges(shown, [past("labs", "red"), past("coding", "grey")]);
    expect(changesText(changes, "2026-12-15")).toBe("Worse since Tue 8 Dec: coding. Better: labs.");
    expect(changesText({ better: [], worse: [] }, "2026-12-15")).toBe(
      "No branch changed colour since Tue 8 Dec.",
    );
    expect(changesText({ better: changes.better, worse: [] }, "2026-12-15")).toBe(
      "Better since Tue 8 Dec: labs.",
    );
  });

  it("leaves out branches that weren't there a week before", () => {
    const changes = weekChanges(shown, [past("labs", "grey"), past("coding", "grey", false)]);
    expect(changes.worse).toEqual([]);
  });
});

describe("dayLabel", () => {
  it("names the calendar day without moving it", () => {
    expect(dayLabel("2026-12-15")).toBe("Tue 15 Dec");
  });
});
