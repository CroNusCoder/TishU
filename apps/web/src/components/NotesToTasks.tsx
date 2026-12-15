import {
  can,
  createTaskResponseSchema,
  decisionResponseSchema,
  MAX_NOTES,
  type NoteDecision,
  type NoteTask,
  notesResponseSchema,
  projectPeopleResponseSchema,
  queryKeys,
  type RecordDecisionRequest,
  TASK_PRIORITIES,
  type TaskPriority,
  teamResponseSchema,
  zonedDateTime,
  zonedDay,
} from "@tishu/shared";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { api } from "@/lib/api";
import { actorOf, useMe, useTeamTimeZone } from "@/lib/me";
import { skillRefsOf } from "@/lib/skills";
import { cn } from "@/lib/utils";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const field =
  "h-11 w-full min-w-0 rounded-md border border-border bg-background px-2.5 text-md text-foreground";
/** As on the New task form: a day with no time is due at 9 PM, team time. */
const DEFAULT_TIME = "21:00";
const PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: "Low",
  normal: "Normal",
  high: "High",
};

type RowState = "waiting" | "made" | "failed";

interface TaskRow {
  key: string;
  tick: boolean;
  title: string;
  projectId: string;
  assigneeId: string | null;
  day: string;
  time: string | null;
  priority: TaskPriority;
  skills: { id: string; name: string }[];
  checklist: string[];
  quote: string | null;
  /** The quote goes into the task's details unless they untick it. It is the only part of the notes kept. */
  keepQuote: boolean;
  state: RowState;
  error: unknown;
}

interface DecisionRow {
  key: string;
  tick: boolean;
  title: string;
  decisionMd: string;
  whyMd: string;
  /** "" is the whole team. */
  projectId: string;
  decidedBy: string;
  quote: string | null;
  state: RowState;
  error: unknown;
}

const quoteDetails = (quote: string) =>
  quote
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/**
 * Step 4.04: tasks from meeting notes. The AI proposes; nothing is made until "Create". The notes live only in this
 * component's state: not in the address, storage or the query cache, and the server keeps no copy.
 */
export function NotesToTasks() {
  const me = useMe();
  const actor = actorOf(me);
  const myId = me?.member.id ?? "";
  const timeZone = useTeamTimeZone();
  const queryClient = useQueryClient();
  const [notes, setNotes] = useState("");
  const [tasks, setTasks] = useState<TaskRow[] | null>(null);
  const [decisions, setDecisions] = useState<DecisionRow[]>([]);
  const [creating, setCreating] = useState(false);
  const [today] = useState(() => zonedDay(Date.now(), timeZone));

  const makeable = (me?.projects ?? []).filter(
    (p) => actor !== null && can(actor, "create_task", { projectId: p.id, assigneeId: actor.id }),
  );
  const mayAssign = (projectId: string) =>
    actor !== null && can(actor, "create_task", { projectId, assigneeId: null });
  const canTagSkills = actor !== null && can(actor, "tag_skills");
  const places = [
    ...(actor && can(actor, "record_decision", { projectId: null })
      ? [{ id: "", name: "The whole team" }]
      : []),
    ...(me?.projects ?? []).filter(
      (p) => actor !== null && can(actor, "record_decision", { projectId: p.id }),
    ),
  ];

  const usedProjects = [...new Set((tasks ?? []).map((t) => t.projectId).filter(Boolean))];
  const people = useQueries({
    queries: usedProjects.map((id) => ({
      queryKey: queryKeys.projectPeople(id),
      queryFn: () => api.get(projectPeopleResponseSchema, `/api/projects/${id}/people`),
    })),
  });
  const peopleOf = (projectId: string) => {
    const at = usedProjects.indexOf(projectId);
    return at < 0 ? undefined : people[at]?.data?.people;
  };
  const team = useQuery({
    queryKey: queryKeys.team,
    enabled: decisions.length > 0,
    queryFn: () => api.get(teamResponseSchema, "/api/team"),
  });
  const deciders = (team.data?.members ?? []).filter((m) => m.role !== "guest");

  const startRows = (found: { tasks: NoteTask[]; decisions: NoteDecision[] }) => {
    const only = makeable.length === 1 ? (makeable[0]?.id ?? "") : "";
    setTasks(
      found.tasks.map((t, i) => {
        const projectId = makeable.some((p) => p.id === t.projectId) ? (t.projectId ?? "") : only;
        return {
          key: `t${i}`,
          // Something that can't be traced back to the notes starts unticked.
          tick: t.quote !== null,
          title: t.title,
          projectId,
          assigneeId: t.assigneeId,
          day: t.day ?? "",
          time: t.time,
          priority: t.priority ?? "normal",
          skills: t.skills,
          checklist: t.checklist,
          quote: t.quote,
          keepQuote: t.quote !== null,
          state: "waiting",
          error: null,
        };
      }),
    );
    const firstPlace = places.some((p) => p.id === "") ? "" : (places[0]?.id ?? "");
    setDecisions(
      found.decisions.map((d, i) => ({
        key: `d${i}`,
        tick: false,
        title: d.title,
        decisionMd: d.decisionMd,
        whyMd: d.whyMd,
        projectId:
          d.projectId !== null && places.some((p) => p.id === d.projectId)
            ? d.projectId
            : firstPlace,
        decidedBy: d.decidedBy,
        quote: d.quote,
        state: "waiting",
        error: null,
      })),
    );
  };

  const find = useMutation({
    // Dropped from the cache as soon as this screen goes, so the notes don't linger in memory.
    gcTime: 0,
    mutationFn: (text: string) => api.post(notesResponseSchema, "/api/ai/notes", { notes: text }),
    onSuccess: startRows,
  });

  const editTask = (key: string, change: Partial<TaskRow>) =>
    setTasks((rows) => rows?.map((row) => (row.key === key ? { ...row, ...change } : row)) ?? rows);
  const editDecision = (key: string, change: Partial<DecisionRow>) =>
    setDecisions((rows) => rows.map((row) => (row.key === key ? { ...row, ...change } : row)));

  /** The assignee the server will accept: someone who can see the project, or no one. */
  const assigneeFor = (row: TaskRow) => {
    if (!mayAssign(row.projectId)) return myId || null;
    const list = peopleOf(row.projectId);
    if (row.assigneeId === null || row.assigneeId === myId || !list) return row.assigneeId;
    return list.some((p) => p.id === row.assigneeId) ? row.assigneeId : null;
  };
  const taskReady = (row: TaskRow) =>
    row.tick && row.state !== "made" && row.title.trim() !== "" && row.projectId !== "";
  const decisionReady = (row: DecisionRow) =>
    row.tick &&
    row.state !== "made" &&
    row.title.trim() !== "" &&
    row.decisionMd.trim() !== "" &&
    row.decidedBy !== "" &&
    places.some((p) => p.id === row.projectId);
  const toMakeTasks = (tasks ?? []).filter(taskReady);
  const toMakeDecisions = decisions.filter(decisionReady);
  const madeTasks = (tasks ?? []).filter((t) => t.state === "made").length;
  const madeDecisions = decisions.filter((d) => d.state === "made").length;

  // One at a time through the normal routes, so each gets the same checks as the New task form. What fails stays.
  const create = async () => {
    setCreating(true);
    for (const row of toMakeTasks) {
      const details = row.keepQuote && row.quote ? quoteDetails(row.quote) : null;
      try {
        await api.post(createTaskResponseSchema, "/api/tasks", {
          projectId: row.projectId,
          title: row.title,
          details,
          assigneeId: assigneeFor(row),
          priority: row.priority,
          dueAt: row.day ? zonedDateTime(row.day, row.time ?? DEFAULT_TIME, timeZone) : null,
          ...(canTagSkills && row.skills.length > 0 ? { skills: skillRefsOf(row.skills) } : {}),
          ...(row.checklist.length > 0 ? { checklist: row.checklist } : {}),
          notifyAssignee: true,
        });
        editTask(row.key, { state: "made", error: null });
      } catch (error) {
        editTask(row.key, { state: "failed", error });
      }
    }
    for (const row of toMakeDecisions) {
      const body: RecordDecisionRequest = {
        title: row.title,
        decisionMd: row.decisionMd,
        whyMd: row.whyMd,
        decidedBy: row.decidedBy,
        decidedOn: today,
        projectId: row.projectId || null,
        taskId: null,
        supersedesId: null,
      };
      try {
        await api.post(decisionResponseSchema, "/api/decisions", body);
        editDecision(row.key, { state: "made", error: null });
      } catch (error) {
        editDecision(row.key, { state: "failed", error });
      }
    }
    setCreating(false);
    await queryClient.invalidateQueries({ queryKey: ["tasks"] });
    if (toMakeDecisions.length > 0)
      await queryClient.invalidateQueries({ queryKey: ["decisions"] });
  };

  const header = (
    <header className="flex items-center justify-between px-3 pt-4 pb-2">
      <Link
        to="/tasks"
        className="flex min-h-11 items-center px-2 text-md font-semibold no-underline"
      >
        {madeTasks + madeDecisions > 0 ? "Done" : "Cancel"}
      </Link>
      <h1 className="text-[17px] font-bold">Tasks from notes</h1>
      <span className="w-[66px]" />
    </header>
  );

  if (tasks === null) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col bg-background">
        {header}
        <form
          className="flex flex-col gap-3 px-5 pt-2 pb-10"
          onSubmit={(e) => {
            e.preventDefault();
            if (notes.trim()) find.mutate(notes.trim());
          }}
        >
          <label className="flex flex-col gap-1.5">
            <span className={fieldLabel}>Paste the notes from a meeting or a call</span>
            <textarea
              value={notes}
              maxLength={MAX_NOTES}
              rows={12}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={
                "Riya will finish the pricing page by Friday.\nWe agreed to drop the free plan."
              }
              className="min-h-[240px] resize-y rounded-md border border-border bg-card px-3.5 py-3 text-md text-foreground placeholder:text-muted-foreground"
            />
          </label>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>The notes aren&apos;t saved. Only the tasks you create are.</span>
            <span>
              {notes.length.toLocaleString()} / {MAX_NOTES.toLocaleString()}
            </span>
          </div>
          <button
            type="submit"
            disabled={find.isPending || !notes.trim()}
            className="flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60"
          >
            {find.isPending ? "Reading the notes…" : "Find tasks"}
          </button>
          {find.isError && (
            <ErrorNote error={find.error} fallback="That didn't work. Try again in a moment." />
          )}
        </form>
      </div>
    );
  }

  const allDone =
    madeTasks + madeDecisions > 0 && toMakeTasks.length === 0 && toMakeDecisions.length === 0;
  const createLabel = [
    toMakeTasks.length > 0 || toMakeDecisions.length === 0
      ? `Create ${toMakeTasks.length} ${toMakeTasks.length === 1 ? "task" : "tasks"}`
      : null,
    toMakeDecisions.length > 0
      ? `${toMakeTasks.length > 0 ? "and record" : "Record"} ${toMakeDecisions.length} ${
          toMakeDecisions.length === 1 ? "decision" : "decisions"
        }`
      : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col bg-background">
      {header}
      <div className="flex flex-col gap-4 px-5 pt-2 pb-10">
        {tasks.length === 0 && decisions.length === 0 ? (
          <p className="text-base text-muted-foreground">
            No tasks found in those notes. Add more detail, or make tasks yourself.
          </p>
        ) : (
          <p className="text-base text-muted-foreground">
            Tick what to keep and check each one. Nothing is made until you press Create.
          </p>
        )}

        {tasks.length > 0 && (
          <section aria-label="Proposed tasks" className="flex flex-col gap-3">
            <h2 className="text-md font-bold">Tasks</h2>
            {tasks.map((row) => (
              <TaskCard
                key={row.key}
                row={row}
                projects={makeable}
                people={peopleOf(row.projectId)}
                myId={myId}
                mayAssign={mayAssign(row.projectId)}
                assigneeId={assigneeFor(row)}
                disabled={creating}
                onChange={(change) => editTask(row.key, change)}
              />
            ))}
          </section>
        )}

        {decisions.length > 0 && (
          <section aria-label="Proposed decisions" className="flex flex-col gap-3">
            <h2 className="text-md font-bold">Decisions for the log</h2>
            <p className="text-sm text-muted-foreground">
              These are drafts. Tick the ones to record.
            </p>
            {decisions.map((row) => (
              <DecisionCard
                key={row.key}
                row={row}
                places={places}
                deciders={deciders}
                disabled={creating}
                onChange={(change) => editDecision(row.key, change)}
              />
            ))}
          </section>
        )}

        {allDone ? (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-md border border-border bg-card p-3"
          >
            <p className="text-base font-semibold">
              {madeTasks > 0 && `Made ${madeTasks} ${madeTasks === 1 ? "task" : "tasks"}`}
              {madeTasks > 0 && madeDecisions > 0 && " and "}
              {madeDecisions > 0 &&
                `${madeTasks > 0 ? "recorded" : "Recorded"} ${madeDecisions} ${
                  madeDecisions === 1 ? "decision" : "decisions"
                }`}
              .
            </p>
            <Link
              to="/tasks"
              className="flex min-h-11 items-center justify-center rounded-md bg-button px-4 text-base font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground"
            >
              Go to tasks
            </Link>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {creating && (
              <p role="status" className="text-sm text-muted-foreground">
                Creating…
              </p>
            )}
            <button
              type="button"
              onClick={() => void create()}
              disabled={creating || (toMakeTasks.length === 0 && toMakeDecisions.length === 0)}
              className="flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60"
            >
              {createLabel}
            </button>
            {madeTasks + madeDecisions === 0 && (
              <button
                type="button"
                onClick={() => {
                  setTasks(null);
                  setDecisions([]);
                  find.reset();
                }}
                disabled={creating}
                className="flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-card px-4 text-base font-semibold text-foreground disabled:opacity-60"
              >
                Back to the notes
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Tick({
  checked,
  label,
  disabled,
  onChange,
}: {
  checked: boolean;
  label: string;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex size-11 flex-none cursor-pointer items-center justify-center">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
        className="size-5 cursor-pointer accent-link"
      />
    </label>
  );
}

function Quote({ quote }: { quote: string | null }) {
  return quote ? (
    <blockquote className="border-l-2 border-border pl-3 text-sm whitespace-pre-wrap text-muted-foreground">
      {quote}
    </blockquote>
  ) : (
    <p className="text-sm text-warn">Couldn&apos;t find where this came from in the notes.</p>
  );
}

function Made({ state, error }: { state: RowState; error: unknown }) {
  if (state === "made")
    return (
      <p role="status" className="text-sm font-semibold text-ok">
        Made
      </p>
    );
  if (state === "failed")
    return <ErrorNote error={error} fallback="Couldn't make this one. Check it and try again." />;
  return null;
}

function TaskCard({
  row,
  projects,
  people,
  myId,
  mayAssign,
  assigneeId,
  disabled,
  onChange,
}: {
  row: TaskRow;
  projects: { id: string; name: string }[];
  people: { id: string; name: string }[] | undefined;
  myId: string;
  mayAssign: boolean;
  assigneeId: string | null;
  disabled: boolean;
  onChange: (change: Partial<TaskRow>) => void;
}) {
  const locked = disabled || row.state === "made";
  const others = (people ?? []).filter((p) => p.id !== myId);
  return (
    <article
      aria-label={row.title || "Untitled task"}
      className={cn(
        "flex flex-col gap-2.5 rounded-md border border-border bg-card p-3",
        !row.tick && "opacity-75",
      )}
    >
      <div className="flex items-start gap-1">
        <Tick
          checked={row.tick}
          label={`Create "${row.title}"`}
          disabled={locked}
          onChange={(tick) => onChange({ tick })}
        />
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="sr-only">Task</span>
          <input
            value={row.title}
            maxLength={200}
            disabled={locked}
            onChange={(e) => onChange({ title: e.target.value })}
            className="h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-md font-medium text-foreground"
          />
        </label>
      </div>
      <Quote quote={row.quote} />
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1">
          <span className={fieldLabel}>Project</span>
          <select
            value={row.projectId}
            disabled={locked}
            onChange={(e) => onChange({ projectId: e.target.value })}
            className={cn(field, "cursor-pointer")}
          >
            {row.projectId === "" && <option value="">Choose…</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={fieldLabel}>Assign to</span>
          <select
            value={assigneeId ?? ""}
            disabled={locked || !mayAssign}
            onChange={(e) => onChange({ assigneeId: e.target.value || null })}
            className={cn(field, "cursor-pointer")}
          >
            {mayAssign && <option value="">No one yet</option>}
            <option value={myId}>You</option>
            {mayAssign &&
              others.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={fieldLabel}>Due</span>
          <input
            type="date"
            value={row.day}
            disabled={locked}
            onChange={(e) => onChange({ day: e.target.value })}
            className={field}
          />
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={fieldLabel}>Priority</span>
          <select
            value={row.priority}
            disabled={locked}
            onChange={(e) => onChange({ priority: e.target.value as TaskPriority })}
            className={cn(field, "cursor-pointer")}
          >
            {TASK_PRIORITIES.map((level) => (
              <option key={level} value={level}>
                {PRIORITY_LABELS[level]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {row.quote && (
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-sm text-foreground">
          <input
            type="checkbox"
            checked={row.keepQuote}
            disabled={locked}
            onChange={(e) => onChange({ keepQuote: e.target.checked })}
            className="size-5 cursor-pointer accent-link"
          />
          Put the quote in the task&apos;s details
        </label>
      )}
      {row.projectId === "" && row.tick && (
        <p className="text-sm text-muted-foreground">Choose a project to create this task.</p>
      )}
      <Made state={row.state} error={row.error} />
    </article>
  );
}

function DecisionCard({
  row,
  places,
  deciders,
  disabled,
  onChange,
}: {
  row: DecisionRow;
  places: { id: string; name: string }[];
  deciders: { id: string; name: string }[];
  disabled: boolean;
  onChange: (change: Partial<DecisionRow>) => void;
}) {
  const locked = disabled || row.state === "made";
  const decider = deciders.some((m) => m.id === row.decidedBy) ? row.decidedBy : "";
  return (
    <article
      aria-label={row.title || "Untitled decision"}
      className={cn(
        "flex flex-col gap-2.5 rounded-md border border-border bg-card p-3",
        !row.tick && "opacity-75",
      )}
    >
      <div className="flex items-start gap-1">
        <Tick
          checked={row.tick}
          label={`Record "${row.title}"`}
          disabled={locked}
          onChange={(tick) => onChange({ tick })}
        />
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="sr-only">Decision title</span>
          <input
            value={row.title}
            maxLength={200}
            disabled={locked}
            onChange={(e) => onChange({ title: e.target.value })}
            className="h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-md font-medium text-foreground"
          />
        </label>
      </div>
      <Quote quote={row.quote} />
      <label className="flex flex-col gap-1">
        <span className={fieldLabel}>What was decided</span>
        <textarea
          value={row.decisionMd}
          maxLength={5000}
          disabled={locked}
          onChange={(e) => onChange({ decisionMd: e.target.value })}
          className="min-h-[70px] resize-y rounded-md border border-border bg-background px-3 py-2.5 text-md text-foreground"
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className={fieldLabel}>Why (optional)</span>
        <textarea
          value={row.whyMd}
          maxLength={5000}
          disabled={locked}
          onChange={(e) => onChange({ whyMd: e.target.value })}
          className="min-h-[56px] resize-y rounded-md border border-border bg-background px-3 py-2.5 text-md text-foreground"
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="flex min-w-0 flex-col gap-1">
          <span className={fieldLabel}>Where</span>
          <select
            value={places.some((p) => p.id === row.projectId) ? row.projectId : "choose"}
            disabled={locked}
            onChange={(e) => onChange({ projectId: e.target.value })}
            className={cn(field, "cursor-pointer")}
          >
            {!places.some((p) => p.id === row.projectId) && <option value="choose">Choose…</option>}
            {places.map((p) => (
              <option key={p.id || "team"} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span className={fieldLabel}>Decided by</span>
          <select
            value={decider}
            disabled={locked}
            onChange={(e) => onChange({ decidedBy: e.target.value })}
            className={cn(field, "cursor-pointer")}
          >
            {decider === "" && <option value="">Choose…</option>}
            {deciders.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Made state={row.state} error={row.error} />
    </article>
  );
}
