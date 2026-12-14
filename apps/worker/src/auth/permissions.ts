import { isManager } from "@tishu/shared";
import type { AuthContext } from "../types";

// The "Who can" table, in one place, until step 1.07 replaces it with `can()` and a test for every cell.
// Interim rules for the five roles (docs/plans/1.05.md):
// - owner and admin: everything, as the old admin.
// - lead: what the old member could do.
// - member: what the old intern could do, with the team's two switches.
// - guest: reads the projects they were given, and works on tasks assigned to them. Creates and edits nothing else.
// Anything not here is open to every signed-in person, subject to which projects they can see.

type Who = Pick<AuthContext, "member" | "team">;

/** Add and edit prompts. */
export function canEditPrompts({ member, team }: Who) {
  if (member.role === "guest") return false;
  return member.role !== "member" || team.internsCanEditPrompts;
}

/** Create a task. Guests only work on what they are given. */
export function canCreateTasks({ member }: Pick<AuthContext, "member">) {
  return member.role !== "guest";
}

/** Create a task assigned to someone else. Anyone who can create tasks can create one for themselves. */
export function canAssignOthers({ member, team }: Who) {
  if (member.role === "guest") return false;
  return member.role !== "member" || team.internsCanAssign;
}

/** Change a task's status and work through its checklist: the person doing it, whoever asked for it, or a manager. */
export function canWorkOnTask(
  { member }: Pick<AuthContext, "member">,
  task: { assigneeId: string | null; createdBy: string },
) {
  return isManager(member.role) || task.assigneeId === member.id || task.createdBy === member.id;
}

/** Change what a task is: title, details, deadline, priority, project, assignee. Also archive it. */
export function canEditTask({ member }: Pick<AuthContext, "member">, task: { createdBy: string }) {
  return isManager(member.role) || task.createdBy === member.id;
}
