import { isHandedIn, type TaskStatus } from "@tishu/shared";
import { and, eq, isNull } from "drizzle-orm";
import { ulid } from "ulid";
import type { Db } from "./db/client";
import { reminders } from "./db/schema";

const REMIND_BEFORE_MS = 3 * 60 * 60 * 1000;

export type ReminderTask = {
  id: string;
  teamId: string;
  assigneeId: string | null;
  dueAt: number | null;
  status: TaskStatus;
  remindBefore: boolean;
  remindAtDeadline: boolean;
};

/** Removes what hasn't gone out yet. Done, archived, or about to be rewritten. */
export const clearReminders = (db: Db, task: { id: string; teamId: string }) =>
  db
    .delete(reminders)
    .where(
      and(
        eq(reminders.taskId, task.id),
        eq(reminders.teamId, task.teamId),
        isNull(reminders.sentAt),
      ),
    );

/** The reminders a task should have: 3 hours before its deadline, and at the deadline. Anything already past is skipped. */
export function remindersFor(task: ReminderTask, now: number) {
  const { assigneeId, dueAt } = task;
  if (assigneeId === null || dueAt === null || isHandedIn(task.status)) return [];

  const wanted: { kind: string; fireAt: number }[] = [];
  if (task.remindBefore) wanted.push({ kind: "due_soon", fireAt: dueAt - REMIND_BEFORE_MS });
  if (task.remindAtDeadline) wanted.push({ kind: "missed", fireAt: dueAt });

  return wanted
    .filter((reminder) => reminder.fireAt > now)
    .map((reminder) => ({
      id: ulid(now),
      teamId: task.teamId,
      taskId: task.id,
      memberId: assigneeId,
      ...reminder,
    }));
}

/** Statements that replace a task's unsent reminders. Run them in the same batch as the change to the task. */
export function rewriteReminders(db: Db, task: ReminderTask, now: number) {
  return [
    clearReminders(db, task),
    ...remindersFor(task, now).map((row) => db.insert(reminders).values(row)),
  ] as const;
}
