import {
  type SavedView,
  type ViewDue,
  type ViewFilters,
  type ViewLayout,
  type ViewStatus,
} from "@tishu/shared";

/**
 * Step 3.10: the Tasks page keeps its filters in the address, so a filtered board can be bookmarked or shared, and a
 * saved view is just a name for one set of them.
 */
export interface TasksSearch {
  project?: string;
  person?: string;
  status?: ViewStatus;
  skill?: string;
  due?: ViewDue;
  layout?: ViewLayout;
  view?: string;
}

/** The filters a view would save, from the address. */
export function filtersOf(search: TasksSearch): ViewFilters {
  const filters: ViewFilters = {};
  if (search.project) filters.projectId = search.project;
  if (search.person) filters.personId = search.person;
  if (search.status) filters.status = search.status;
  if (search.skill) filters.skillId = search.skill;
  if (search.due) filters.due = search.due;
  return filters;
}

/** The address for a saved view. */
export function searchOfView(view: Pick<SavedView, "id" | "filters" | "layout">): TasksSearch {
  const { projectId, personId, status, skillId, due } = view.filters;
  return {
    view: view.id,
    project: projectId,
    person: personId,
    status,
    skill: skillId,
    due,
    layout: view.layout === "board" ? undefined : view.layout,
  };
}

/** Whether the page still shows exactly what the view saved, so there's nothing to update. */
export function matchesView(view: Pick<SavedView, "filters" | "layout">, search: TasksSearch) {
  const now = filtersOf(search);
  const saved = view.filters;
  const keys = new Set([...Object.keys(now), ...Object.keys(saved)]) as Set<keyof ViewFilters>;
  return (
    [...keys].every((key) => now[key] === saved[key]) && (search.layout ?? "board") === view.layout
  );
}

/** Views for the picker: the viewer's own first, then those others shared, each by name. */
export function groupViews(views: SavedView[]) {
  const byName = (a: SavedView, b: SavedView) => a.name.localeCompare(b.name);
  return {
    mine: views.filter((v) => v.mine).sort(byName),
    shared: views.filter((v) => !v.mine && v.shared).sort(byName),
  };
}
