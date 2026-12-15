import type { PaletteResponse } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { matchesWords, moveActive, paletteItems } from "./palette";

const empty: PaletteResponse = { jump: null, tasks: [], projects: [], people: [], guides: [] };
const all = { newTask: true, capture: true };

describe("the palette's list", () => {
  it("shows only commands before anything is typed", () => {
    const items = paletteItems("", undefined, all);
    expect(items.every((i) => i.group === "Commands")).toBe(true);
    expect(items.map((i) => i.label)).toEqual(
      expect.arrayContaining(["New task", "Post check-in", "Go to map", "Quick capture"]),
    );
  });

  it("leaves out commands the member can't use", () => {
    const labels = paletteItems("", undefined, { newTask: false, capture: false }).map(
      (i) => i.label,
    );
    expect(labels).not.toContain("New task");
    expect(labels).not.toContain("Quick capture");
    expect(labels).toContain("Go to map");
  });

  it("puts a task key's task first, then matching commands, results and a full search", () => {
    const results: PaletteResponse = {
      jump: { id: "t1", key: "KOV-42", title: "Fix login" },
      tasks: [{ id: "t2", key: "KOV-7", title: "Map labels", status: "todo", projectName: "Kova" }],
      projects: [{ id: "p1", name: "Map work" }],
      people: [{ id: "m1", name: "Asha Rao" }],
      guides: [{ id: "g1", title: "Map tips", projectName: null }],
    };
    const items = paletteItems("map", results, all);
    expect(items.map((i) => i.group)).toEqual([
      "Jump",
      "Commands",
      "Tasks",
      "Projects",
      "People",
      "Guides",
      "Search",
    ]);
    expect(items[0]?.action).toEqual({ kind: "go", target: { to: "/tasks/$id", id: "t1" } });
    expect(items.find((i) => i.group === "Projects")?.action).toEqual({
      kind: "go",
      target: { to: "/tasks", project: "p1" },
    });
    expect(items.find((i) => i.group === "People")?.action).toEqual({
      kind: "go",
      target: { to: "/tasks", person: "m1" },
    });
    expect(items.find((i) => i.group === "Guides")?.hint).toBe("Team library");
    expect(items.at(-1)?.action).toEqual({ kind: "go", target: { to: "/search", q: "map" } });
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it("shows nothing from the server while results are on their way", () => {
    const items = paletteItems("check", undefined, all);
    expect(items.map((i) => i.label)).toEqual(["Post check-in"]);
    expect(paletteItems("zzz", empty, all).map((i) => i.group)).toEqual(["Search"]);
  });

  it("matches every word, in any order, ignoring case", () => {
    expect(matchesWords("Go to map", "MAP go")).toBe(true);
    expect(matchesWords("Go to map", "map team")).toBe(false);
  });
});

describe("moving through the list", () => {
  it("wraps at both ends and jumps to the first and last", () => {
    expect(moveActive(0, 3, "ArrowUp")).toBe(2);
    expect(moveActive(2, 3, "ArrowDown")).toBe(0);
    expect(moveActive(1, 3, "Home")).toBe(0);
    expect(moveActive(0, 3, "End")).toBe(2);
    expect(moveActive(0, 0, "ArrowDown")).toBe(-1);
  });
});
