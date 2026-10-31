export const queryKeys = {
  me: ["me"],
  team: ["team"],
  projectTree: ["projects", "tree"],
  members: ["members"],
  memberOptions: ["members", "options"],
  home: ["home"],
  allTasks: ["tasks"],
  tasks: (scope: "mine" | "everyone") => ["tasks", scope] as const,
  task: (id: string) => ["task", id] as const,
  prompts: ["prompts"],
  prompt: (id: string) => ["prompt", id] as const,
  projectPeople: (id: string) => ["projects", id, "people"] as const,
} as const;
