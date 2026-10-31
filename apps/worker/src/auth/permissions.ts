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

/** Change a task's status: your own tasks, or any task for an admin. */
export function canChangeTaskStatus(
  { member }: Pick<AuthContext, "member">,
  task: { assigneeId: string | null },
) {
  return member.role === "admin" || task.assigneeId === member.id;
}
