import type { AuthContext } from "../types";

// The "Who can" table from tech-plan §6, in one place. Anything not here is open to every signed-in member, subject to
// which projects they can see.

/** Add and edit prompts. */
export function canEditPrompts({ member, team }: Pick<AuthContext, "member" | "team">) {
  return member.role !== "intern" || team.internsCanEditPrompts;
}

/** Create a task assigned to someone else. Anyone can create one for themselves. */
export function canAssignOthers({ member, team }: Pick<AuthContext, "member" | "team">) {
  return member.role !== "intern" || team.internsCanAssign;
}

/** Change a task's status and work through its checklist: the person doing it, whoever asked for it, or an admin. */
export function canWorkOnTask(
  { member }: Pick<AuthContext, "member">,
  task: { assigneeId: string | null; createdBy: string },
) {
  return member.role === "admin" || task.assigneeId === member.id || task.createdBy === member.id;
}

/** Change what a task is: title, details, deadline, priority, project, assignee. Also archive it. */
export function canEditTask({ member }: Pick<AuthContext, "member">, task: { createdBy: string }) {
  return member.role === "admin" || task.createdBy === member.id;
}
