import { describe, expect, it } from "vitest";
import {
  compareHealth,
  type HistoryNode,
  mapHistoryQuerySchema,
  type OwnSnapshot,
  rollUpHistory,
} from "../src/map-history";

// Labs > Coding Lab > Python; Labs > Electronics Lab.
const rows = [
  { id: "labs", parentId: null, name: "Labs" },
  { id: "coding", parentId: "labs", name: "Coding Lab" },
  { id: "python", parentId: "coding", name: "Python" },
  { id: "electronics", parentId: "labs", name: "Electronics Lab" },
];

const snap = (over: Partial<OwnSnapshot> = {}): OwnSnapshot => ({
  open: 0,
  overdue: 0,
  done: 0,
  level: "grey",
  reason: { kind: "nothing_open" },
  ...over,
});

const own = new Map<string, OwnSnapshot>([
  ["labs", snap()],
  ["coding", snap({ open: 1, done: 2, level: "green", reason: { kind: "on_track", open: 1 } })],
  [
    "python",
    snap({ open: 2, overdue: 1, done: 1, level: "amber", reason: { kind: "overdue", count: 1 } }),
  ],
  [
    "electronics",
    snap({ open: 1, overdue: 1, level: "red", reason: { kind: "long_overdue", count: 1 } }),
  ],
]);

const byId = (nodes: HistoryNode[]) => new Map(nodes.map((node) => [node.id, node]));

describe("rollUpHistory", () => {
  it("rolls counts and the worst health up the tree, keeping map order", () => {
    const nodes = rollUpHistory(rows, own, () => true);
    expect(nodes.map((node) => node.id)).toEqual(["labs", "coding", "python", "electronics"]);
    const map = byId(nodes);
    expect(map.get("coding")).toMatchObject({ open: 3, overdue: 1, done: 3, existed: true });
    expect(map.get("coding")?.health).toEqual({
      level: "amber",
      reason: { kind: "overdue", count: 1 },
      from: { id: "python", name: "Python" },
    });
    expect(map.get("labs")).toMatchObject({ open: 4, overdue: 2, done: 3 });
    expect(map.get("labs")?.health.level).toBe("red");
    expect(map.get("labs")?.health.from).toEqual({ id: "electronics", name: "Electronics Lab" });
  });

  it("counts only what this member sees inside, as the live map does", () => {
    // A member of Python sees Labs and Coding Lab only as the branches above.
    const map = byId(rollUpHistory(rows, own, (id) => id === "python"));
    expect(map.get("coding")).toMatchObject({ open: 2, overdue: 1, done: 1 });
    expect(map.get("labs")?.health.level).toBe("amber");
    expect(map.get("electronics")).toMatchObject({ open: 0, overdue: 0, done: 0 });
    expect(map.get("electronics")?.health.level).toBe("grey");
  });

  it("greys a project that had no snapshot that day, and still counts what was under it", () => {
    const newer = new Map(own);
    newer.delete("coding");
    const map = byId(rollUpHistory(rows, newer, () => true));
    expect(map.get("coding")).toMatchObject({ existed: false, open: 2, overdue: 1 });
    expect(map.get("labs")?.existed).toBe(true);
  });

  it("treats a project whose parent it can't see as a root", () => {
    const nodes = rollUpHistory(rows.slice(2), own, () => true);
    expect(nodes.map((node) => node.id)).toEqual(["python", "electronics"]);
  });

  it("gives nothing for a day with no snapshots", () => {
    const nodes = rollUpHistory(rows, new Map(), () => true);
    expect(nodes.every((node) => !node.existed && node.health.level === "grey")).toBe(true);
  });
});

describe("compareHealth", () => {
  const before = rollUpHistory(rows, own, () => true);
  const node = (id: string, level: "grey" | "green" | "amber" | "red", existed = true) => ({
    id,
    name: id,
    existed,
    health: { level },
  });

  it("lists branches that got better or worse", () => {
    const result = compareHealth(
      [node("labs", "amber"), node("coding", "red"), node("electronics", "green")],
      before,
    );
    expect(result.better.map((change) => change.id)).toEqual(["labs", "electronics"]);
    expect(result.worse).toEqual([{ id: "coding", name: "coding", was: "amber", now: "red" }]);
  });

  it("doesn't count green and grey as a change", () => {
    const greenBefore = rollUpHistory(
      rows.slice(0, 1),
      new Map([["labs", snap({ open: 1, level: "green", reason: { kind: "on_track", open: 1 } })]]),
      () => true,
    );
    expect(compareHealth([node("labs", "grey")], greenBefore)).toEqual({ better: [], worse: [] });
  });

  it("leaves out branches that didn't exist on the earlier day, or don't exist now", () => {
    const newer = rollUpHistory(rows, new Map([["labs", snap()]]), () => true);
    expect(compareHealth([node("coding", "red")], newer).worse).toEqual([]);
    expect(compareHealth([node("coding", "red", false)], before).worse).toEqual([]);
  });
});

describe("mapHistoryQuerySchema", () => {
  it("takes a date and nothing else", () => {
    expect(mapHistoryQuerySchema.safeParse({ day: "2026-12-01" }).success).toBe(true);
    expect(mapHistoryQuerySchema.safeParse({ day: "2026-13-01" }).success).toBe(false);
    expect(mapHistoryQuerySchema.safeParse({ day: "2026-12-01", x: "1" }).success).toBe(false);
  });
});
