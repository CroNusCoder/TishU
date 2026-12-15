import type { PaletteResponse } from "@tishu/shared";

/**
 * Step 3.10: what the command palette lists. Pure, so the order and the access rules can be tested without a browser.
 * The server already left out anything the member may not see; commands are filtered here by what they may do.
 */

export type PaletteTarget =
  | { to: "/tasks/$id"; id: string }
  | { to: "/guides/$id"; id: string }
  | { to: "/tasks"; project?: string; person?: string }
  | { to: "/search"; q: string }
  | { to: "/" | "/map" | "/library" | "/team" | "/checkin" | "/tasks/new" };

export type PaletteAction = { kind: "go"; target: PaletteTarget } | { kind: "capture" | "help" };

export type PaletteGroup =
  "Jump" | "Commands" | "Tasks" | "Projects" | "People" | "Guides" | "Search";

export interface PaletteItem {
  /** Unique within the list; also the option's element id. */
  id: string;
  group: PaletteGroup;
  label: string;
  /** A second, quieter line: a task's key and project, a guide's project. */
  hint?: string;
  action: PaletteAction;
}

export interface PaletteAbilities {
  newTask: boolean;
  capture: boolean;
}

const COMMANDS: (Omit<PaletteItem, "group"> & {
  needs?: keyof PaletteAbilities;
  words?: string;
})[] = [
  {
    id: "cmd-new-task",
    label: "New task",
    needs: "newTask",
    action: { kind: "go", target: { to: "/tasks/new" } },
  },
  {
    id: "cmd-checkin",
    label: "Post check-in",
    words: "checkin standup",
    action: { kind: "go", target: { to: "/checkin" } },
  },
  { id: "cmd-map", label: "Go to map", action: { kind: "go", target: { to: "/map" } } },
  { id: "cmd-home", label: "Go to Home", action: { kind: "go", target: { to: "/" } } },
  { id: "cmd-tasks", label: "Go to Tasks", action: { kind: "go", target: { to: "/tasks" } } },
  {
    id: "cmd-library",
    label: "Go to Library",
    words: "guides prompts",
    action: { kind: "go", target: { to: "/library" } },
  },
  {
    id: "cmd-team",
    label: "Go to Team",
    words: "people",
    action: { kind: "go", target: { to: "/team" } },
  },
  {
    id: "cmd-capture",
    label: "Quick capture",
    needs: "capture",
    words: "note idea",
    action: { kind: "capture" },
  },
  { id: "cmd-help", label: "Keyboard shortcuts", words: "keys help", action: { kind: "help" } },
];

/** Every word typed appears somewhere in the label (or its extra words), ignoring case. */
export function matchesWords(text: string, query: string) {
  const haystack = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word));
}

/**
 * The flat list the arrow keys move through, in the order shown: a task key's own task first, then commands that
 * match, then tasks, projects, people and guides, and last a full search for what was typed.
 */
export function paletteItems(
  query: string,
  results: PaletteResponse | undefined,
  abilities: PaletteAbilities,
): PaletteItem[] {
  const typed = query.trim();
  const items: PaletteItem[] = [];
  if (typed && results?.jump) {
    const { id, key, title } = results.jump;
    items.push({
      id: `jump-${id}`,
      group: "Jump",
      label: title,
      hint: key,
      action: { kind: "go", target: { to: "/tasks/$id", id } },
    });
  }
  for (const { needs, words, ...command } of COMMANDS) {
    if (needs && !abilities[needs]) continue;
    if (typed && !matchesWords(`${command.label} ${words ?? ""}`, typed)) continue;
    items.push({ ...command, group: "Commands" });
  }
  if (!typed || !results) return items;
  for (const task of results.tasks) {
    items.push({
      id: `task-${task.id}`,
      group: "Tasks",
      label: task.title,
      hint: `${task.key} · ${task.projectName}`,
      action: { kind: "go", target: { to: "/tasks/$id", id: task.id } },
    });
  }
  for (const project of results.projects) {
    items.push({
      id: `project-${project.id}`,
      group: "Projects",
      label: project.name,
      hint: "Its tasks",
      action: { kind: "go", target: { to: "/tasks", project: project.id } },
    });
  }
  for (const person of results.people) {
    items.push({
      id: `person-${person.id}`,
      group: "People",
      label: person.name,
      hint: "Their tasks",
      action: { kind: "go", target: { to: "/tasks", person: person.id } },
    });
  }
  for (const guide of results.guides) {
    items.push({
      id: `guide-${guide.id}`,
      group: "Guides",
      label: guide.title,
      hint: guide.projectName ?? "Team library",
      action: { kind: "go", target: { to: "/guides/$id", id: guide.id } },
    });
  }
  items.push({
    id: "search-all",
    group: "Search",
    label: `Search everything for “${typed}”`,
    action: { kind: "go", target: { to: "/search", q: typed } },
  });
  return items;
}

/** The next highlighted row for an arrow key, wrapping at the ends. */
export function moveActive(
  current: number,
  count: number,
  key: "ArrowDown" | "ArrowUp" | "Home" | "End",
) {
  if (count === 0) return -1;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const step = key === "ArrowDown" ? 1 : -1;
  return (((current + step) % count) + count) % count;
}
