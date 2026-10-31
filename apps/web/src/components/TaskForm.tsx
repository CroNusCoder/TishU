import {
  addIstDays,
  ApiError,
  createTaskResponseSchema,
  istDateTime,
  istDay,
  istInputValues,
  nextIstWeekday,
  okResponseSchema,
  projectPeopleResponseSchema,
  queryKeys,
  TASK_PRIORITIES,
  type TaskDetail,
  type TaskPriority,
  type UpdateTaskRequest,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { CalendarIcon, ClockIcon } from "@/components/icons";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";
import { invalidateTask } from "@/lib/tasks";
import { cn } from "@/lib/utils";

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
};
const DEFAULT_TIME = "21:00";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const dateBox =
  "flex h-12 min-w-0 items-center gap-2 rounded-md border border-border bg-card px-3 text-muted-foreground";
const dateInput =
  "w-full min-w-0 bg-transparent text-md font-medium text-foreground outline-none [color-scheme:inherit]";

function errorMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 403) {
    return "You can't assign tasks to other people. Ask an admin.";
  }
  if (error instanceof ApiError && error.status === 400) {
    return "That person can't see this project. Pick someone else.";
  }
  return "That didn't save. Check your connection and try again.";
}

/** New task, and Edit task when given a task. */
export function TaskForm({ task }: { task?: TaskDetail }) {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const myId = me?.member.id ?? "";
  const existing = task?.dueAt ? istInputValues(task.dueAt) : null;

  const [title, setTitle] = useState(task?.title ?? "");
  const [details, setDetails] = useState(task?.details ?? "");
  const [projectId, setProjectId] = useState(task?.projectId ?? "");
  const [assigneeId, setAssigneeId] = useState<string | null>(task ? task.assigneeId : myId);
  const [day, setDay] = useState(existing?.day ?? "");
  const [time, setTime] = useState(existing?.time ?? DEFAULT_TIME);
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? "normal");
  const [today] = useState(() => istDay(Date.now()));

  const projects = me?.projects ?? [];
  const chosenProject = projectId || projects[0]?.id || "";
  const people = useQuery({
    queryKey: queryKeys.projectPeople(chosenProject),
    enabled: chosenProject !== "",
    queryFn: () => api.get(projectPeopleResponseSchema, `/api/projects/${chosenProject}/people`),
  });

  const canAssign = me?.can.assignOthers ?? false;
  const others = (people.data?.people ?? []).filter((p) => p.id !== myId);
  // Someone who can't see the newly chosen project can't keep the task.
  const assigneeVisible =
    assigneeId === null ||
    assigneeId === myId ||
    !people.data ||
    others.some((p) => p.id === assigneeId);
  const assignee = assigneeVisible ? assigneeId : null;
  const assigneeName =
    assignee === myId ? "you" : (others.find((p) => p.id === assignee)?.name ?? null);

  const quickPicks = [
    { label: "Today 9 PM", day: today },
    { label: "Tomorrow", day: addIstDays(today, 1) },
    { label: "Monday", day: nextIstWeekday(today, 1) },
    { label: "In a week", day: addIstDays(today, 7) },
  ];

  const dueAt = day ? istDateTime(day, time || DEFAULT_TIME) : null;

  const save = useMutation({
    mutationFn: async () => {
      if (!task) {
        const made = await api.post(createTaskResponseSchema, "/api/tasks", {
          projectId: chosenProject,
          title,
          details: details.trim() || null,
          assigneeId: assignee,
          priority,
          dueAt,
        });
        return made.id;
      }
      // Only what changed, so someone can edit a task without being allowed to reassign it.
      const change: UpdateTaskRequest = {};
      if (title.trim() !== task.title) change.title = title;
      if ((details.trim() || null) !== task.details) change.details = details.trim() || null;
      if (chosenProject !== task.projectId) change.projectId = chosenProject;
      if (assignee !== task.assigneeId) change.assigneeId = assignee;
      if (priority !== task.priority) change.priority = priority;
      if (dueAt !== task.dueAt) change.dueAt = dueAt;
      if (Object.keys(change).length > 0) {
        await api.patch(okResponseSchema, `/api/tasks/${task.id}`, change);
      }
      return task.id;
    },
    onSuccess: async (id) => {
      await invalidateTask(queryClient, id);
      await navigate(task ? { to: "/tasks/$id", params: { id } } : { to: "/tasks" });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (title.trim() && chosenProject) save.mutate();
  };

  return (
    <form onSubmit={submit} className="mx-auto flex h-full w-full max-w-2xl flex-col bg-background">
      <header className="flex items-center justify-between px-3 pt-4 pb-2">
        <Link
          to={task ? "/tasks/$id" : "/tasks"}
          {...(task ? { params: { id: task.id } } : {})}
          className="flex min-h-11 items-center px-2 text-md font-semibold no-underline"
        >
          Cancel
        </Link>
        <h1 className="text-[17px] font-bold">{task ? "Edit task" : "New task"}</h1>
        {/* Holds the title in the middle until the Templates link arrives in Step 21. */}
        <span className="w-[66px]" />
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-5 pt-1 pb-5">
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Task</span>
          <input
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="h-12 rounded-md border border-border bg-card px-3.5 text-[16px] font-medium text-foreground"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Details (optional)</span>
          <textarea
            maxLength={10_000}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            className="min-h-[70px] resize-none rounded-md border border-border bg-card px-3.5 py-3 text-md text-foreground"
          />
        </label>

        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Project</span>
          <select
            required
            value={chosenProject}
            onChange={(e) => setProjectId(e.target.value)}
            className="h-12 cursor-pointer rounded-md border border-border bg-card px-3 text-md font-medium text-foreground"
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
          </select>
          {projects.length === 0 && (
            <span className="text-sm text-muted-foreground">
              You aren&apos;t on any projects yet. Ask an admin to add you.
            </span>
          )}
        </label>

        <fieldset className="flex flex-col gap-2">
          <legend className={cn(fieldLabel, "mb-2")}>Assign to</legend>
          <div className="flex flex-wrap gap-2">
            {[...(canAssign ? others : []), ...(myId ? [{ id: myId, name: "Me" }] : [])].map(
              (person) => {
                const on = assignee === person.id;
                return (
                  <button
                    key={person.id}
                    type="button"
                    aria-pressed={on}
                    // An intern with no assignee is treated as themselves, so "nobody" isn't offered to them.
                    onClick={() => setAssigneeId(on && canAssign ? null : person.id)}
                    className={cn(
                      "flex h-11 cursor-pointer items-center gap-2 rounded-sm pr-3.5 pl-1.5 text-base font-semibold text-foreground",
                      on ? "border-2 border-primary bg-accent" : "border border-border bg-card",
                    )}
                  >
                    <Avatar
                      name={person.name}
                      size={32}
                      className={cn("rounded-xl", on && "bg-primary text-primary-foreground")}
                    />
                    {person.name}
                  </button>
                );
              },
            )}
          </div>
        </fieldset>

        <div className="flex flex-col gap-2">
          <span className={fieldLabel}>Deadline (IST)</span>
          <div className="grid grid-cols-2 gap-2.5">
            <label className={dateBox}>
              <CalendarIcon size={18} />
              <span className="sr-only">Date</span>
              <input
                type="date"
                value={day}
                onChange={(e) => setDay(e.target.value)}
                className={dateInput}
              />
            </label>
            <label className={dateBox}>
              <ClockIcon size={18} />
              <span className="sr-only">Time</span>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className={dateInput}
              />
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            {quickPicks.map((pick) => {
              const on = day === pick.day && time === DEFAULT_TIME;
              return (
                <button
                  key={pick.label}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setDay(pick.day);
                    setTime(DEFAULT_TIME);
                  }}
                  className={cn(
                    "min-h-11 cursor-pointer rounded-sm px-3 text-sm",
                    on
                      ? "bg-accent font-semibold text-link"
                      : "border border-border bg-card font-medium text-foreground",
                  )}
                >
                  {pick.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className={fieldLabel}>Priority</span>
          <div className="grid grid-cols-3 gap-1 rounded-md border border-border bg-card p-1">
            {TASK_PRIORITIES.map((level) => {
              const on = priority === level;
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setPriority(level)}
                  className={cn(
                    "min-h-11 cursor-pointer rounded-sm text-base font-semibold",
                    on
                      ? level === "high"
                        ? "bg-danger-soft text-danger"
                        : "bg-accent text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {PRIORITY_LABELS[level]}
                </button>
              );
            })}
          </div>
        </div>

        {!task && assigneeName && (
          <p className="text-sm text-muted-foreground">
            This goes straight onto {assigneeName === "you" ? "your" : `${assigneeName}'s`} list.
          </p>
        )}
        {save.isError && (
          <p role="alert" className="text-sm text-danger">
            {errorMessage(save.error)}
          </p>
        )}
      </div>

      <div className="border-t border-border bg-background px-5 pt-3 pb-[calc(20px+env(safe-area-inset-bottom))]">
        <button
          type="submit"
          disabled={save.isPending || !title.trim() || !chosenProject}
          className="h-[52px] w-full cursor-pointer rounded-lg bg-primary text-[16px] font-semibold text-primary-foreground disabled:opacity-50"
        >
          {task ? "Save changes" : "Assign task"}
        </button>
      </div>
    </form>
  );
}
