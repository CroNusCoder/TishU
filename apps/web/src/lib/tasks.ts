import {
  dueBucket,
  formatDue,
  formatIstWeekdayDay,
  formatOverdue,
  type HomeResponse,
  type ListTasksResponse,
  type MeResponse,
  okResponseSchema,
  queryKeys,
  type TaskDetail,
  type TaskStatus,
  type TaskSummary,
} from "@tishu/shared";
import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { managesTeam } from "@/lib/me";

export type DueTone = "overdue" | "today" | "plain" | "done";

export const DUE_TEXT: Record<DueTone, string> = {
  overdue: "text-danger",
  today: "text-warn",
  plain: "text-muted-foreground",
  done: "text-ok",
};

export const DUE_CHIP: Record<DueTone, string> = {
  overdue: "bg-danger-soft text-danger",
  today: "bg-warn-soft text-warn",
  plain: "text-muted-foreground",
  done: "bg-ok-soft text-ok",
};

export const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To do",
  doing: "In progress",
  done: "Done",
};

export function dueTone(task: Pick<TaskSummary, "status" | "dueAt">, now: number): DueTone {
  if (task.status === "done") return "done";
  if (task.dueAt === null) return "plain";
  const bucket = dueBucket(task.dueAt, now);
  return bucket === "overdue" ? "overdue" : bucket === "today" ? "today" : "plain";
}

export function dueText(
  task: Pick<TaskSummary, "status" | "dueAt" | "doneAt">,
  now: number,
  options: { short?: boolean; plainDone?: boolean } = {},
) {
  if (task.status === "done") {
    const date = task.doneAt === null ? "Done" : formatIstWeekdayDay(task.doneAt);
    return options.plainDone || task.doneAt === null ? date : `Done · ${date}`;
  }
  if (task.dueAt === null) return "No deadline";
  return task.dueAt < now
    ? formatOverdue(task.dueAt, now, options)
    : formatDue(task.dueAt, now, options);
}

/** The server decides, on every request. This only hides buttons that would be refused. */
export function canWork(
  me: MeResponse | null,
  task: Pick<TaskSummary, "assigneeId" | "createdBy">,
) {
  if (!me) return false;
  return managesTeam(me) || task.assigneeId === me.member.id || task.createdBy === me.member.id;
}

export function invalidateTask(queryClient: QueryClient, id?: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.allTasks }),
    queryClient.invalidateQueries({ queryKey: queryKeys.home }),
    queryClient.invalidateQueries({ queryKey: ["projects"] }),
    ...(id ? [queryClient.invalidateQueries({ queryKey: queryKeys.task(id) })] : []),
  ]);
}

/** Changes a task's status straight away. If the save fails, the refetch puts the real value back. */
export function useSetTaskStatus() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: TaskStatus }) =>
      api.patch(okResponseSchema, `/api/tasks/${id}`, { status }),
    onMutate: async ({ id, status }) => {
      await Promise.all([
        queryClient.cancelQueries({ queryKey: queryKeys.allTasks }),
        queryClient.cancelQueries({ queryKey: queryKeys.home }),
        queryClient.cancelQueries({ queryKey: queryKeys.task(id) }),
      ]);
      const doneAt = status === "done" ? Date.now() : null;
      queryClient.setQueriesData<ListTasksResponse>({ queryKey: queryKeys.allTasks }, (current) =>
        current
          ? { tasks: current.tasks.map((t) => (t.id === id ? { ...t, status, doneAt } : t)) }
          : current,
      );
      queryClient.setQueryData<TaskDetail>(
        queryKeys.task(id),
        (current) => current && { ...current, status, doneAt },
      );
      if (status === "done") {
        const without = (list: TaskSummary[]) => list.filter((t) => t.id !== id);
        queryClient.setQueryData<HomeResponse>(
          queryKeys.home,
          (current) =>
            current && {
              overdue: without(current.overdue),
              today: without(current.today),
              week: without(current.week),
            },
        );
      }
    },
    onSettled: (_data, _error, { id }) => invalidateTask(queryClient, id),
  });
}
