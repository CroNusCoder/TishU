import type { ProjectNode, TaskSummary } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import {
  ancestors,
  boxPeopleLine,
  branchIds,
  flatten,
  hasAccessBelow,
  layout,
  notOnProjectText,
  openAtFirst,
  orderAfterDrag,
  peopleLine,
  siblingsOf,
  summarise,
} from "./map";

const node = (id: string, children: ProjectNode[] = []): ProjectNode => ({
  id,
  parentId: null,
  name: id,
  status: "live",
  sort: 0,
  open: 0,
  overdue: 0,
  done: 0,
  people: [],
  ownerMemberId: null,
  canContribute: true,
  canManage: false,
  ownerName: null,
  health: { level: "grey", reason: { kind: "nothing_open" }, from: null },
  nextDueAt: null,
  toReview: 0,
  onePersonOnly: false,
  children,
});

const TZ = "Asia/Kolkata";

const tree = [
  node("root", [
    node("labs", [node("coding"), node("electronics"), node("language")]),
    node("contest"),
    node("website"),
  ]),
];

// 15:00 IST on 10 June 2026.
const NOW = Date.UTC(2026, 5, 10, 9, 30);

const task = (fields: Partial<TaskSummary>): TaskSummary => ({
  id: "t",
  number: 1,
  key: "TSK-1",
  title: "T",
  status: "todo",
  priority: "normal",
  dueAt: null,
  doneAt: null,
  projectId: "coding",
  projectName: "coding",
  assigneeId: "a",
  assigneeName: "Asha Rao",
  createdBy: "x",
  reviewerId: null,
  promptId: null,
  promptTitle: null,
  ...fields,
});

describe("walking the tree", () => {
  it("flattens parents before children, with depth", () => {
    expect(flatten(tree).map((n) => [n.id, n.depth])).toEqual([
      ["root", 0],
      ["labs", 1],
      ["coding", 2],
      ["electronics", 2],
      ["language", 2],
      ["contest", 1],
      ["website", 1],
    ]);
  });

  it("finds a branch and the names above something", () => {
    const labs = tree[0]?.children[0];
    expect(labs && branchIds(labs)).toEqual(["labs", "coding", "electronics", "language"]);
    expect(ancestors(tree, "coding")).toEqual(["root", "labs"]);
    expect(ancestors(tree, "root")).toEqual([]);
  });

  it("finds siblings, including at the top", () => {
    expect(siblingsOf(tree, "contest").map((n) => n.id)).toEqual(["labs", "contest", "website"]);
    expect(siblingsOf(tree, "root").map((n) => n.id)).toEqual(["root"]);
  });
});

describe("what a box says", () => {
  it("rolls tasks up through the branch, and takes people from the tree", () => {
    const asha = { id: "a", name: "Asha Rao", open: 1 };
    const summaries = summarise(
      [{ ...node("labs", [node("coding"), node("electronics")]), people: [asha] }],
      [
        task({ id: "1", projectId: "coding" }),
        task({ id: "2", projectId: "electronics" }),
        task({ id: "3", projectId: "elsewhere" }),
      ],
      NOW,
      TZ,
    );
    expect(summaries.get("labs")?.people).toEqual([asha]);
    expect(summaries.get("labs")?.tasks.map((t) => t.id)).toEqual(["1", "2"]);
  });

  it("a project you aren't on shows counts, and never a task's title", () => {
    const notMine = { ...node("labs", [node("coding")]), canContribute: false, open: 3 };
    const summaries = summarise(
      [notMine],
      [task({ title: "Private", projectId: "coding", dueAt: NOW + 1000 })],
      NOW,
      TZ,
    );
    expect(summaries.get("labs")).toMatchObject({
      tasks: [],
      next: { text: "3 open", tone: "none" },
    });
    expect(JSON.stringify(summaries.get("labs"))).not.toContain("Private");
    // Their own project underneath still shows it.
    expect(summaries.get("coding")?.next.text).toContain("Private");

    const next = (fields: Partial<ProjectNode>) =>
      summarise([{ ...notMine, ...fields }], [], NOW, TZ).get("labs")?.next;
    expect(next({ open: 0 })).toEqual({ text: "Nothing open", tone: "none" });
    expect(next({ open: 3, overdue: 1 })).toEqual({
      text: "3 open · 1 overdue",
      tone: "overdue",
    });
    // The next deadline's day, but not what it is.
    expect(next({ open: 3, nextDueAt: Date.UTC(2026, 5, 15, 5, 30) })).toEqual({
      text: "3 open · next Mon 15 Jun",
      tone: "none",
    });
  });

  it("opens the way down to your own project, and says why you can't see inside others", () => {
    const off = (id: string, children: ProjectNode[] = []) => ({
      ...node(id, children),
      canContribute: false,
    });
    const coding = node("coding");
    const labs = off("labs", [coding, off("electronics")]);
    const roots = [off("root", [labs, off("website")])];
    expect([...openAtFirst(roots)].sort()).toEqual(["labs", "root"]);
    // Nothing extra for an admin, who can work everywhere: only the top starts open.
    expect([...openAtFirst(tree)]).toEqual(["root"]);

    expect(hasAccessBelow(labs)).toBe(true);
    expect(hasAccessBelow(coding)).toBe(false);
    expect(notOnProjectText(labs)).toContain("part of this");
    expect(notOnProjectText(off("website"))).toContain("Ask an admin");
  });

  it("the next line is the soonest open task, in the colour of its deadline", () => {
    const next = (tasks: TaskSummary[]) => summarise(tree, tasks, NOW, TZ).get("coding")?.next;
    expect(next([])).toEqual({ text: "Nothing open", tone: "none" });
    expect(next([task({ title: "A" })])).toEqual({ text: "1 open", tone: "none" });
    expect(next([task({ title: "Late", dueAt: NOW - 1000 })])).toEqual({
      text: "Overdue: Late",
      tone: "overdue",
    });
    // 21:00 IST today.
    expect(next([task({ title: "MCQs", dueAt: Date.UTC(2026, 5, 10, 15, 30) })])).toEqual({
      text: "Next: MCQs · Today, 9:00 PM",
      tone: "today",
    });
    expect(next([task({ title: "Far", dueAt: Date.UTC(2026, 5, 15, 5, 30) })])).toEqual({
      text: "Next: Far · Mon 15 Jun",
      tone: "later",
    });
    expect(
      next([
        task({ title: "Later", dueAt: NOW + 2000 }),
        task({ title: "Sooner", dueAt: NOW + 1000 }),
        task({ title: "Finished", dueAt: NOW - 5000, status: "done" }),
      ])?.text,
    ).toContain("Sooner");
  });

  it("reads deadlines in the team's timezone, not the browser's", () => {
    const due = Date.UTC(2026, 5, 10, 20, 0); // 1:30 AM on the 11th in India, 9 PM on the 10th in London.
    const nextIn = (timeZone: string) =>
      summarise(tree, [task({ title: "Q", dueAt: due })], NOW, timeZone).get("coding")?.next;
    expect(nextIn("Asia/Kolkata")).toEqual({ text: "Next: Q · Thu 11 Jun", tone: "later" });
    expect(nextIn("Europe/London")).toEqual({ text: "Next: Q · Today, 9:00 PM", tone: "today" });
  });

  it("names people by first name, and counts the rest", () => {
    expect(peopleLine([])).toBe("No one yet");
    expect(peopleLine([{ name: "Asha Rao" }])).toBe("Asha");
    expect(peopleLine(["A B", "C D", "E F", "G H"].map((name) => ({ name })))).toBe("A, C, E +1");
    expect(boxPeopleLine(null, [{ name: "Asha Rao" }])).toBe("Asha");
    expect(boxPeopleLine("Asha Rao", [{ name: "Asha Rao" }])).toBe("Asha leads");
    expect(boxPeopleLine("Asha Rao", [{ name: "Asha Rao" }, { name: "Ravi K" }])).toBe(
      "Asha leads · Ravi",
    );
  });
});

describe("the laid-out map", () => {
  it("runs left to right, with one edge per parent and child", () => {
    const { nodes, edges } = layout(tree);
    const x = (id: string) => nodes.find((n) => n.node.id === id)?.x ?? 0;
    expect(x("root")).toBeLessThan(x("labs"));
    expect(x("labs")).toBeLessThan(x("coding"));
    expect(edges).toHaveLength(6);
  });

  it("keeps siblings in their saved order, top to bottom, whichever order that is", () => {
    const y = (roots: ProjectNode[], id: string) =>
      layout(roots).nodes.find((n) => n.node.id === id)?.y ?? 0;
    const ids = ["a", "b", "c", "d", "e"];
    for (const order of [ids, [...ids].reverse(), ["c", "a", "e", "b", "d"]]) {
      const roots = [
        node(
          "top",
          order.map((id) => node(id)),
        ),
      ];
      const positions = order.map((id) => y(roots, id));
      expect(positions).toEqual([...positions].sort((p, q) => p - q));
    }
  });

  it("copes with no projects, and several roots", () => {
    expect(layout([])).toEqual({ nodes: [], edges: [] });
    expect(layout([node("a"), node("b")]).nodes).toHaveLength(2);
  });
});

describe("dragging to reorder", () => {
  const siblings = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("gives the new order once a box passes another", () => {
    const y = { a: 100, b: 10, c: 200 };
    expect(orderAfterDrag(siblings, "a", (id) => y[id as keyof typeof y])).toEqual(["b", "a", "c"]);
  });

  it("says nothing changed if it didn't pass anything", () => {
    const y = { a: 0, b: 100, c: 200 };
    expect(orderAfterDrag(siblings, "a", (id) => y[id as keyof typeof y])).toBeNull();
  });
});
