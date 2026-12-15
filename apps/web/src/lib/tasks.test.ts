import { type Actor, DEFAULT_TEAM_SETTINGS, type TaskSummary } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import {
  BOARD_COLUMNS,
  cardAction,
  homeAction,
  dueText,
  dueTone,
  filterOptions,
  filterTasks,
  inDueRange,
  inColumn,
  withTaskStatus,
  NOBODY,
} from "./tasks";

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
    reviewerId: null,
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

describe("the due range filter (step 3.10)", () => {
  const timeZone = "Asia/Kolkata";
  const now = Date.UTC(2026, 5, 10, 6, 30); // Wednesday 12:00 in Kolkata
  const hour = 3_600_000;
  const at = (dueAt: number | null, status: TaskSummary["status"] = "todo") => ({ dueAt, status });

  it("puts each task in one range, in the team's timezone", () => {
    expect(inDueRange(at(now - hour), "overdue", now, timeZone)).toBe(true);
    expect(inDueRange(at(now + hour), "today", now, timeZone)).toBe(true);
    // 23:00 in Kolkata is still today there.
    expect(inDueRange(at(now + 11 * hour), "today", now, timeZone)).toBe(true);
    expect(inDueRange(at(now + 13 * hour), "today", now, timeZone)).toBe(false);
    expect(inDueRange(at(now + 30 * 24 * hour), "later", now, timeZone)).toBe(true);
    expect(inDueRange(at(null), "none", now, timeZone)).toBe(true);
    expect(inDueRange(at(null), "today", now, timeZone)).toBe(false);
    expect(inDueRange(at(now), "none", now, timeZone)).toBe(false);
  });

  it("never calls a finished task overdue", () => {
    expect(inDueRange(at(now - hour, "done"), "overdue", now, timeZone)).toBe(false);
  });

  it("filters the list with the other filters", () => {
    const tasks = [
      task({ id: "x", key: "K-1", title: "Late", dueAt: now - hour }),
      task({ id: "y", key: "K-2", title: "Open", dueAt: null }),
    ];
    const due = { range: "none" as const, now, timeZone };
    expect(
      filterTasks(tasks, { words: "", projectId: "", personId: "", due }).map((t) => t.id),
    ).toEqual(["y"]);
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

const person = (id: string, role: Actor["role"]): Actor => ({
  id,
  role,
  settings: DEFAULT_TEAM_SETTINGS,
  ownBranchIds: [],
});

describe("board columns", () => {
  it("put every status in exactly one column, changes asked with in progress", () => {
    const statuses = ["todo", "doing", "submitted", "changes_requested", "done"] as const;
    for (const status of statuses) {
      expect(BOARD_COLUMNS.filter((c) => inColumn(c.key, status)).length, status).toBe(1);
    }
    expect(inColumn("doing", "changes_requested")).toBe(true);
    expect(inColumn("review", "submitted")).toBe(true);
  });
});

describe("homeAction", () => {
  const intern = person("m-intern", "member");
  const boss = person("m-boss", "owner");
  const reviewed = { assigneeId: "m-intern", createdBy: "m-boss", reviewerId: "m-boss" };

  it("lets the assignee hand in a to-do from Home when someone else checks it", () => {
    expect(homeAction(intern, task({ ...reviewed, status: "todo" }))).toEqual({
      kind: "open",
      label: "Hand in",
    });
    expect(homeAction(intern, task({ ...reviewed, status: "doing" }))).toEqual({
      kind: "open",
      label: "Hand in",
    });
  });

  it("ticks a to-do done when nobody reviews it, and gives the reviewer the tick too", () => {
    expect(homeAction(intern, task({ ...reviewed, reviewerId: null, status: "todo" }))).toEqual({
      kind: "status",
      label: "Mark done",
      status: "done",
    });
    expect(homeAction(boss, task({ ...reviewed, status: "todo" }))).toEqual({
      kind: "status",
      label: "Mark done",
      status: "done",
    });
  });

  it("offers nothing on someone else's to-do that the member can't finish", () => {
    expect(
      homeAction(intern, task({ ...reviewed, assigneeId: "m-other", status: "todo" })),
    ).toBeNull();
  });
});

describe("cardAction", () => {
  const intern = person("m-intern", "member");
  const boss = person("m-boss", "owner");
  const reviewed = { assigneeId: "m-intern", createdBy: "m-boss", reviewerId: "m-boss" };

  it("starts, then hands in when someone else checks the work", () => {
    expect(cardAction(intern, task({ ...reviewed, status: "todo" }))).toEqual({
      kind: "status",
      label: "Start",
      status: "doing",
    });
    expect(cardAction(intern, task({ ...reviewed, status: "doing" }))).toEqual({
      kind: "open",
      label: "Hand in",
    });
    expect(cardAction(intern, task({ ...reviewed, status: "changes_requested" }))).toEqual({
      kind: "open",
      label: "Hand in",
    });
    expect(cardAction(intern, task({ ...reviewed, status: "submitted" }))).toBeNull();
    expect(cardAction(intern, task({ ...reviewed, status: "done" }))).toBeNull();
  });

  it("marks done straight away when nobody reviews", () => {
    const own = { ...reviewed, reviewerId: null };
    expect(cardAction(intern, task({ ...own, status: "doing" }))).toEqual({
      kind: "status",
      label: "Mark done",
      status: "done",
    });
    expect(cardAction(intern, task({ ...own, status: "done" }))).toMatchObject({
      label: "Reopen",
    });
  });

  it("offers the reviewer Review, Mark done and Reopen", () => {
    expect(cardAction(boss, task({ ...reviewed, status: "submitted" }))).toEqual({
      kind: "open",
      label: "Review",
    });
    expect(cardAction(boss, task({ ...reviewed, status: "doing" }))).toMatchObject({
      label: "Mark done",
    });
    expect(cardAction(boss, task({ ...reviewed, status: "done" }))).toMatchObject({
      label: "Reopen",
    });
  });

  it("offers nothing to someone with no say, or while signed out", () => {
    const other = person("m-other", "member");
    expect(cardAction(other, task({ ...reviewed, status: "todo" }))).toBeNull();
    expect(cardAction(null, task({ ...reviewed, status: "todo" }))).toBeNull();
  });
});

describe("withTaskStatus", () => {
  const one = task({ id: "t1", status: "doing" });
  const other = task({ id: "t2", status: "done", doneAt: 5 });

  it("changes the task in a list and keeps where older done tasks start", () => {
    const list = { tasks: [one, other], olderDoneBefore: 100, olderDoneBeforeId: null };
    expect(withTaskStatus(list, "t1", "done", 9)).toEqual({
      tasks: [{ ...one, status: "done", doneAt: 9 }, other],
      olderDoneBefore: 100,
      olderDoneBeforeId: null,
    });
  });

  it("changes the task in pages of older done tasks too", () => {
    const pages = {
      pages: [{ tasks: [other], olderDoneBefore: null, olderDoneBeforeId: null }],
      pageParams: [{ before: 100, id: null }],
    };
    expect(withTaskStatus(pages, "t2", "doing", null)).toEqual({
      ...pages,
      pages: [
        {
          tasks: [{ ...other, status: "doing", doneAt: null }],
          olderDoneBefore: null,
          olderDoneBeforeId: null,
        },
      ],
    });
    expect(withTaskStatus(undefined, "t1", "done", 1)).toBeUndefined();
  });
});
