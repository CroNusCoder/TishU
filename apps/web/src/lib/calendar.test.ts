import { istDateTime, type TaskSummary } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { dayTitle, monthGrid, monthOf, monthTitle, shiftMonth, tasksByDay } from "./calendar";

const task = (title: string, dueAt: number | null): TaskSummary => ({
  id: title,
  number: 1,
  key: "TSK-1",
  title,
  status: "todo",
  priority: "normal",
  dueAt,
  doneAt: null,
  projectId: "p",
  projectName: "P",
  assigneeId: null,
  assigneeName: null,
  createdBy: "x",
  reviewerId: null,
  promptId: null,
  promptTitle: null,
});

describe("the month grid", () => {
  it("always starts on a Monday and ends on a Sunday", () => {
    for (const month of ["2026-07", "2026-11", "2027-02", "2028-02", "2026-12"]) {
      const cells = monthGrid(month);
      expect(cells[0]?.label.startsWith("Mon"), month).toBe(true);
      expect(cells.at(-1)?.label.startsWith("Sun"), month).toBe(true);
      expect(cells.length % 7, month).toBe(0);
    }
  });

  it("a month starting on Sunday needs six weeks", () => {
    // The design's November 2026: 26 Oct to 6 Dec.
    const cells = monthGrid("2026-11");
    expect(cells).toHaveLength(42);
    expect(cells[0]).toMatchObject({ day: "2026-10-26", date: 26, inMonth: false });
    expect(cells[6]).toMatchObject({ day: "2026-11-01", date: 1, inMonth: true });
    expect(cells.at(-1)).toMatchObject({ day: "2026-12-06", inMonth: false });
  });

  it("a month that starts and ends mid-week is filled in from its neighbours", () => {
    // July 2026 starts on a Wednesday and ends on a Friday.
    const cells = monthGrid("2026-07");
    expect(cells).toHaveLength(35);
    expect(cells.slice(0, 2).map((c) => c.inMonth)).toEqual([false, false]);
    expect(cells[2]).toMatchObject({ day: "2026-07-01", inMonth: true });
    expect(cells.at(-3)).toMatchObject({ day: "2026-07-31", inMonth: true });
    expect(cells.slice(-2).map((c) => c.day)).toEqual(["2026-08-01", "2026-08-02"]);
  });

  it("a month that fits exactly has no neighbours at all", () => {
    // February 2027 starts on a Monday and has 28 days.
    const cells = monthGrid("2027-02");
    expect(cells).toHaveLength(28);
    expect(cells.every((c) => c.inMonth)).toBe(true);
  });

  it("knows a leap February", () => {
    expect(monthGrid("2028-02").filter((c) => c.inMonth)).toHaveLength(29);
    expect(monthGrid("2027-02").filter((c) => c.inMonth)).toHaveLength(28);
  });

  it("every day appears once, in order", () => {
    const days = monthGrid("2026-03").map((c) => c.day);
    expect(new Set(days).size).toBe(days.length);
    expect([...days].sort()).toEqual(days);
  });
});

describe("moving between months", () => {
  it("crosses years both ways", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    expect(monthOf("2026-11-01")).toBe("2026-11");
  });

  it("names them", () => {
    expect(monthTitle("2026-11")).toBe("November 2026");
    expect(dayTitle("2026-10-31")).toBe("Sat, 31 Oct");
  });
});

describe("tasks near midnight", () => {
  it("23:30 IST is that day, though it's 18:00 UTC", () => {
    const dueAt = istDateTime("2026-06-10", "23:30");
    expect(new Date(dueAt).toISOString()).toBe("2026-06-10T18:00:00.000Z");
    expect(tasksByDay([task("Late", dueAt)]).has("2026-06-10")).toBe(true);
  });

  it("00:10 IST is the next day, though it's still the same UTC date", () => {
    const dueAt = istDateTime("2026-06-11", "00:10");
    expect(new Date(dueAt).toISOString()).toBe("2026-06-10T18:40:00.000Z");
    const days = tasksByDay([task("Early", dueAt)]);
    expect(days.has("2026-06-11")).toBe(true);
    expect(days.has("2026-06-10")).toBe(false);
  });

  it("a task at the very end of a month stays in that month", () => {
    const dueAt = istDateTime("2026-07-31", "23:59");
    expect(tasksByDay([task("Last", dueAt)]).has("2026-07-31")).toBe(true);
    const next = istDateTime("2026-08-01", "00:00");
    expect(tasksByDay([task("First", next)]).has("2026-08-01")).toBe(true);
  });

  it("sorts each day by time, and skips tasks with no deadline", () => {
    const days = tasksByDay([
      task("Evening", istDateTime("2026-06-10", "21:00")),
      task("Morning", istDateTime("2026-06-10", "09:00")),
      task("Whenever", null),
    ]);
    expect(days.get("2026-06-10")?.map((t) => t.title)).toEqual(["Morning", "Evening"]);
    expect(days.size).toBe(1);
  });
});
