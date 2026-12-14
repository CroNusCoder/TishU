import { describe, expect, it } from "vitest";
import {
  endsInText,
  guidesMissing,
  heavyBranches,
  mapOverlaysResponseSchema,
  type OverlayProject,
} from "../src/map-overlays";

// Labs > Coding Lab > Python; Labs > Electronics Lab.
const projects: OverlayProject[] = [
  { id: "labs", parentId: null, name: "Labs" },
  { id: "coding", parentId: "labs", name: "Coding Lab" },
  { id: "python", parentId: "coding", name: "Python" },
  { id: "electronics", parentId: "labs", name: "Electronics Lab" },
];
const all = new Set(projects.map((p) => p.id));
const names = new Map([
  ["asha", "Asha"],
  ["bilal", "Bilal"],
]);

describe("guidesMissing", () => {
  const open = new Map([
    ["labs", 0],
    ["coding", 2],
    ["python", 1],
    ["electronics", 3],
  ]);

  it("marks projects with open tasks and no guide here or above", () => {
    const missing = guidesMissing({
      projects,
      visible: all,
      withGuide: new Set(),
      openByProject: open,
    });
    expect(missing.map((p) => p.id)).toEqual(["coding", "python", "electronics"]);
  });

  it("counts a guide on the project or the nearest one above, like a task does", () => {
    const missing = guidesMissing({
      projects,
      visible: all,
      withGuide: new Set(["coding"]),
      openByProject: open,
    });
    // Python finds Coding Lab's guide.
    expect(missing.map((p) => p.id)).toEqual(["electronics"]);
    // A guide on Labs covers everything under it.
    expect(
      guidesMissing({ projects, visible: all, withGuide: new Set(["labs"]), openByProject: open }),
    ).toEqual([]);
  });

  it("stops at a project this member can't see, and lists only those they can", () => {
    // A member on Python only: Labs' guide is out of sight, as it would be on their task.
    const missing = guidesMissing({
      projects,
      visible: new Set(["python"]),
      withGuide: new Set(["labs"]),
      openByProject: open,
    });
    expect(missing).toEqual([{ id: "python", name: "Python", open: 1 }]);
  });

  it("leaves out projects with nothing open", () => {
    expect(
      guidesMissing({
        projects,
        visible: all,
        withGuide: new Set(),
        openByProject: new Map([["labs", 0]]),
      }),
    ).toEqual([]);
  });
});

describe("heavyBranches", () => {
  it("marks a branch where one person holds more than half the open tasks, counting what's under it", () => {
    const heavy = heavyBranches({
      projects,
      visible: all,
      names,
      counts: [
        { projectId: "python", memberId: "asha", open: 3 },
        { projectId: "coding", memberId: "bilal", open: 1 },
        { projectId: "electronics", memberId: "bilal", open: 1 },
        { projectId: "electronics", memberId: "asha", open: 1 },
      ],
    });
    expect(heavy.map((h) => [h.id, h.memberId, h.held, h.open])).toEqual([
      // Labs: Asha holds 4 of the 6 open there and below.
      ["labs", "asha", 4, 6],
      ["coding", "asha", 3, 4],
      ["python", "asha", 3, 3],
    ]);
  });

  it("doesn't mark exactly half, a single open task, or unassigned work", () => {
    expect(
      heavyBranches({
        projects,
        visible: new Set(["electronics"]),
        names,
        counts: [
          { projectId: "electronics", memberId: "asha", open: 1 },
          { projectId: "electronics", memberId: "bilal", open: 1 },
        ],
      }),
    ).toEqual([]);
    expect(
      heavyBranches({
        projects,
        visible: new Set(["electronics"]),
        names,
        counts: [{ projectId: "electronics", memberId: "asha", open: 1 }],
      }),
    ).toEqual([]);
    // Unassigned tasks count toward the total only.
    expect(
      heavyBranches({
        projects,
        visible: new Set(["electronics"]),
        names,
        counts: [
          { projectId: "electronics", memberId: null, open: 3 },
          { projectId: "electronics", memberId: "asha", open: 2 },
        ],
      }),
    ).toEqual([]);
  });

  it("counts only the projects this member can see", () => {
    const heavy = heavyBranches({
      projects,
      visible: new Set(["coding"]),
      names,
      counts: [
        { projectId: "python", memberId: "asha", open: 5 },
        { projectId: "coding", memberId: "bilal", open: 2 },
      ],
    });
    expect(heavy).toEqual([
      {
        id: "coding",
        name: "Coding Lab",
        memberId: "bilal",
        personName: "Bilal",
        held: 2,
        open: 2,
      },
    ]);
  });
});

describe("the rest", () => {
  it("says when someone ends", () => {
    expect(endsInText(0)).toBe("Ends today");
    expect(endsInText(1)).toBe("Ends tomorrow");
    expect(endsInText(9)).toBe("Ends in 9 days");
  });

  it("has a response schema that takes an empty answer", () => {
    expect(
      mapOverlaysResponseSchema.parse({
        guides: { missing: [] },
        ending: [],
        workload: { people: [], heavy: [] },
        goals: [],
      }),
    ).toBeTruthy();
  });
});
