import type { TaskSummary } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { dueText, dueTone, filterOptions, filterTasks, NOBODY } from "./tasks";

const task = (over: Partial<TaskSummary>): TaskSummary =>
  ({
    id: "t",
    number: 1,
    key: "KOV-1",
    title: "Task",
    status: "todo",
    priority: "normal",
    dueAt: null,
    doneAt: null,
    projectId: "p1",
    projectName: "Sales",
    assigneeId: null,
    assigneeName: null,
    createdBy: "m1",
    promptId: null,
    promptTitle: null,
    checklistTotal: 0,
    checklistDone: 0,
    ...over,
  }) as TaskSummary;

describe("Tasks filters (step 1.11)", () => {
  const list = [
    task({
      id: "a",
      key: "KOV-1",
      title: "Call Asha",
      projectId: "p1",
      projectName: "Sales",
      assigneeId: "m2",
      assigneeName: "Ravi",
    }),
    task({
      id: "b",
      key: "KOV-2",
      title: "Fix site",
      projectId: "p2",
      projectName: "Ops",
      assigneeId: "m3",
      assigneeName: "Asha",
    }),
    task({ id: "c", key: "KOV-3", title: "Plan week", projectId: "p2", projectName: "Ops" }),
  ];
  const ids = (found: TaskSummary[]) => found.map((t) => t.id);

  it("lists each project and person once, by name", () => {
    expect(filterOptions(list)).toEqual({
      projects: [
        { id: "p2", name: "Ops" },
        { id: "p1", name: "Sales" },
      ],
      people: [
        { id: "m3", name: "Asha" },
        { id: "m2", name: "Ravi" },
      ],
    });
  });

  it("filters by project, person, nobody, words and key together", () => {
    const none = { words: "", projectId: "", personId: "" };
    expect(ids(filterTasks(list, none))).toEqual(["a", "b", "c"]);
    expect(ids(filterTasks(list, { ...none, projectId: "p2" }))).toEqual(["b", "c"]);
    expect(ids(filterTasks(list, { ...none, personId: "m2" }))).toEqual(["a"]);
    expect(ids(filterTasks(list, { ...none, personId: NOBODY }))).toEqual(["c"]);
    expect(ids(filterTasks(list, { ...none, words: "kov-2" }))).toEqual(["b"]);
    expect(ids(filterTasks(list, { words: "plan", projectId: "p2", personId: NOBODY }))).toEqual([
      "c",
    ]);
    expect(ids(filterTasks(list, { words: "plan", projectId: "p1", personId: "" }))).toEqual([]);
  });
});

describe("deadlines in the team's timezone (step 1.11)", () => {
  const now = Date.UTC(2026, 5, 10, 14, 0); // 10:00 New York, 19:30 Kolkata
  const due = Date.UTC(2026, 5, 11, 1, 0); // 21:00 New York, 06:30 tomorrow in Kolkata

  it("is due today in New York and tomorrow in Kolkata", () => {
    const t = task({ dueAt: due });
    expect(dueTone(t, now, "America/New_York")).toBe("today");
    expect(dueText(t, now, { timeZone: "America/New_York" })).toBe("Today, 9:00 PM");
    expect(dueTone(t, now, "Asia/Kolkata")).toBe("plain");
    expect(dueText(t, now)).toBe("Tomorrow, 6:30 AM");
  });
});
