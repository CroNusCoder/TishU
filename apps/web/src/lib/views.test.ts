import type { SavedView } from "@tishu/shared";
import { describe, expect, it } from "vitest";
import { filtersOf, groupViews, matchesView, searchOfView } from "./views";

const view = (over: Partial<SavedView>): SavedView => ({
  id: "v1",
  name: "Mine",
  filters: {},
  layout: "board",
  shared: false,
  mine: true,
  canEdit: true,
  ownerName: "Asha",
  updatedAt: 0,
  ...over,
});

describe("saved views and the address", () => {
  it("round-trips a view's filters and layout", () => {
    const saved = view({
      filters: { projectId: "p1", personId: "nobody", status: "doing", skillId: "s1", due: "week" },
      layout: "list",
    });
    const search = searchOfView(saved);
    expect(search).toEqual({
      view: "v1",
      project: "p1",
      person: "nobody",
      status: "doing",
      skill: "s1",
      due: "week",
      layout: "list",
    });
    expect(filtersOf(search)).toEqual(saved.filters);
    expect(matchesView(saved, search)).toBe(true);
  });

  it("leaves the board layout out of the address, as it's the default", () => {
    expect(searchOfView(view({})).layout).toBeUndefined();
    expect(matchesView(view({}), {})).toBe(true);
  });

  it("notices a changed filter or layout", () => {
    const saved = view({ filters: { projectId: "p1" } });
    expect(matchesView(saved, { project: "p2" })).toBe(false);
    expect(matchesView(saved, { project: "p1", due: "today" })).toBe(false);
    expect(matchesView(saved, { project: "p1", layout: "list" })).toBe(false);
  });

  it("lists the viewer's own views, then others' shared ones, by name", () => {
    const views = [
      view({ id: "a", name: "Zed" }),
      view({ id: "b", name: "Alpha", mine: false, shared: true }),
      view({ id: "c", name: "Beta" }),
    ];
    const { mine, shared } = groupViews(views);
    expect(mine.map((v) => v.id)).toEqual(["c", "a"]);
    expect(shared.map((v) => v.id)).toEqual(["b"]);
  });
});
