import {
  addQuarters,
  formatQuarter,
  type Goal,
  type GoalProgressMode,
  goalResponseSchema,
  type GoalStatus,
  GOAL_STATUSES,
  GOAL_STATUS_LABELS,
  goalsResponseSchema,
  listMembersResponseSchema,
  MAX_GOAL_PROJECTS,
  okResponseSchema,
  queryKeys,
  type SaveGoalRequest,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { BackIcon, ChevronRightIcon, PlusIcon } from "@/components/icons";
import { Markdown } from "@/components/Markdown";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 3.03: the quarter's goals. No design file: built from the tokens and the Weekly review screens.

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";
const muted = "text-base text-muted-foreground";
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const field =
  "min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-button px-4 text-md font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground no-underline hover:text-foreground disabled:cursor-default disabled:opacity-60";

const goalsQuery = (quarter: string) => ({
  queryKey: queryKeys.goals(quarter),
  queryFn: () =>
    api.get(goalsResponseSchema, quarter ? `/api/goals?quarter=${quarter}` : "/api/goals"),
});

const goalQuery = (id: string) => ({
  queryKey: queryKeys.goal(id),
  queryFn: () => api.get(goalResponseSchema, `/api/goals/${id}`),
});

const STATUS_TONES: Record<GoalStatus, string> = {
  on_track: "bg-ok-soft text-ok",
  at_risk: "bg-warn-soft text-warn",
  done: "bg-accent text-link",
  dropped: "bg-muted text-muted-foreground",
};

export function GoalStatusBadge({ status }: { status: GoalStatus }) {
  return (
    <span
      className={cn("flex-none rounded-md px-2 py-0.5 text-sm font-semibold", STATUS_TONES[status])}
    >
      {GOAL_STATUS_LABELS[status]}
    </span>
  );
}

/** A bar and its figure. `percent` null: nothing counts toward it yet. */
export function GoalBar({ title, percent }: { title: string; percent: number | null }) {
  return (
    <div className="flex items-center gap-3">
      <div
        role="progressbar"
        aria-label={`${title}: progress`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? 0}
        className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-link" style={{ width: `${percent ?? 0}%` }} />
      </div>
      <span className="w-11 flex-none text-right text-base font-semibold tabular-nums text-foreground">
        {percent === null ? "–" : `${percent}%`}
      </span>
    </div>
  );
}

function progressLine(goal: Goal) {
  if (goal.progressMode === "manual") return "Progress set by hand";
  if (goal.total === 0) return "No tasks in its branches this quarter yet";
  return `${goal.approved} of ${goal.total} ${goal.total === 1 ? "task" : "tasks"} approved this quarter`;
}

function GoalCard({ goal, canManage }: { goal: Goal; canManage: boolean }) {
  const branches = goal.projects.map((p) => p.name);
  if (goal.hiddenProjects > 0) branches.push(`${goal.hiddenProjects} more`);
  return (
    <li className={card} data-testid="goal">
      <div className="flex items-start justify-between gap-3">
        <h2 className="min-w-0 text-md font-semibold break-words text-foreground">{goal.title}</h2>
        <GoalStatusBadge status={goal.status} />
      </div>
      <GoalBar title={goal.title} percent={goal.percent} />
      <p className="text-sm text-muted-foreground">{progressLine(goal)}</p>
      {goal.whyMd && (
        <div className="text-base text-foreground">
          <Markdown source={goal.whyMd} />
        </div>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-base">
        <dt className="text-muted-foreground">Owner</dt>
        <dd className="text-foreground">{goal.owner?.name ?? "No one yet"}</dd>
        <dt className="text-muted-foreground">Branches</dt>
        <dd className="break-words text-foreground">
          {branches.length > 0 ? branches.join(", ") : "None"}
        </dd>
      </dl>
      {canManage && (
        <Link
          to="/goals/$id/edit"
          params={{ id: goal.id }}
          className={cn(secondary, "self-start")}
          aria-label={`Edit ${goal.title}`}
        >
          Edit
        </Link>
      )}
    </li>
  );
}

/** `/goals`: one quarter's goals, this quarter unless another is picked. */
export function GoalsScreen({ quarter }: { quarter?: string }) {
  const navigate = useNavigate();
  const goals = useQuery(goalsQuery(quarter ?? ""));
  const data = goals.data;
  const shown = data?.quarter ?? quarter;
  const go = (to: string) => navigate({ to: "/goals", search: { quarter: to } });
  const full = data ? data.activeCount >= data.limit : false;

  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title font-bold tracking-[-0.02em]">Goals</h1>
        {data?.canManage && (
          <Link
            to="/goals/new"
            search={{ quarter: data.quarter }}
            className={cn(primary, full && "pointer-events-none opacity-60")}
            aria-disabled={full}
            tabIndex={full ? -1 : undefined}
          >
            <PlusIcon size={18} />
            Add a goal
          </Link>
        )}
      </div>

      {shown && (
        <div className="flex max-w-3xl items-center gap-2">
          <button
            type="button"
            className={cn(secondary, "w-11 px-0")}
            aria-label="Previous quarter"
            onClick={() => void go(addQuarters(shown, -1))}
          >
            <BackIcon size={18} />
          </button>
          <div className="min-w-0 flex-1 text-center">
            <div className="text-md font-semibold text-foreground">{formatQuarter(shown)}</div>
            {data && data.quarter !== data.currentQuarter && (
              <button
                type="button"
                className="min-h-11 cursor-pointer text-base font-semibold text-link"
                onClick={() => void go(data.currentQuarter)}
              >
                Back to this quarter
              </button>
            )}
          </div>
          <button
            type="button"
            className={cn(secondary, "w-11 px-0")}
            aria-label="Next quarter"
            onClick={() => void go(addQuarters(shown, 1))}
          >
            <ChevronRightIcon size={18} />
          </button>
        </div>
      )}

      {data && (
        <p className={cn(muted, "max-w-3xl")} data-testid="goal-limit">
          {data.activeCount} of {data.limit} active goals.{" "}
          {full
            ? "That's the most a quarter can have: mark one done or dropped to add another."
            : "Five at most, so each one gets real attention."}
        </p>
      )}

      {goals.isPending && <ListSkeleton className="max-w-3xl" />}
      {goals.isError && (
        <ErrorNote
          error={goals.error}
          fallback="We couldn't load the goals. Reload to try again."
        />
      )}
      {data && data.goals.length === 0 && (
        <p className={cn(muted, "max-w-3xl")} data-testid="goals-empty">
          {data.canManage
            ? "No goals for this quarter yet. Add up to five things the team is working toward."
            : "No goals for this quarter yet."}
        </p>
      )}
      {data && data.goals.length > 0 && (
        <ul className="flex max-w-3xl flex-col gap-3">
          {data.goals.map((goal) => (
            <GoalCard key={goal.id} goal={goal} canManage={data.canManage} />
          ))}
        </ul>
      )}
    </div>
  );
}

type FormState = {
  title: string;
  whyMd: string;
  quarter: string;
  ownerMemberId: string;
  progressMode: GoalProgressMode;
  manualPercent: string;
  status: GoalStatus;
  projectIds: string[];
};

const blankForm = (quarter: string): FormState => ({
  title: "",
  whyMd: "",
  quarter,
  ownerMemberId: "",
  progressMode: "tasks",
  manualPercent: "0",
  status: "on_track",
  projectIds: [],
});

const formOf = (goal: Goal): FormState => ({
  title: goal.title,
  whyMd: goal.whyMd,
  quarter: goal.quarter,
  ownerMemberId: goal.owner?.id ?? "",
  progressMode: goal.progressMode,
  manualPercent: String(goal.manualPercent ?? 0),
  status: goal.status,
  projectIds: goal.projects.map((p) => p.id),
});

function requestOf(form: FormState): SaveGoalRequest {
  const percent = Number.parseInt(form.manualPercent, 10);
  return {
    title: form.title,
    whyMd: form.whyMd,
    quarter: form.quarter,
    ownerMemberId: form.ownerMemberId || null,
    progressMode: form.progressMode,
    manualPercent: Number.isNaN(percent) ? null : Math.min(100, Math.max(0, percent)),
    status: form.status,
    projectIds: form.projectIds,
  };
}

/** `/goals/new` and `/goals/$id/edit`, for owners and admins. */
export function GoalFormScreen({ id, quarter }: { id?: string; quarter?: string }) {
  const existing = useQuery({ ...goalQuery(id ?? ""), enabled: Boolean(id) });
  const current = useQuery({ ...goalsQuery(""), enabled: !id && !quarter });
  const startQuarter = quarter ?? current.data?.currentQuarter;
  const title = id ? "Edit goal" : "Add a goal";

  const loading = id ? existing.isPending : !startQuarter;
  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <div className="flex items-center gap-2">
        <Link
          to="/goals"
          search={{ quarter: existing.data?.goal.quarter ?? startQuarter }}
          aria-label="Back to goals"
          className="flex size-11 items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="text-title font-bold tracking-[-0.02em]">{title}</h1>
      </div>
      {loading && <ListSkeleton className="max-w-xl" />}
      {existing.isError && (
        <ErrorNote
          error={existing.error}
          fallback="We couldn't load that goal. Reload to try again."
        />
      )}
      {id && existing.data && <GoalForm key={id} id={id} initial={formOf(existing.data.goal)} />}
      {!id && startQuarter && <GoalForm initial={blankForm(startQuarter)} />}
    </div>
  );
}

function GoalForm({ id, initial }: { id?: string; initial: FormState }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe();
  const [form, setForm] = useState(initial);
  const [archiving, setArchiving] = useState(false);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((was) => ({ ...was, [key]: value }));

  const people = useQuery({
    queryKey: queryKeys.members,
    queryFn: () => api.get(listMembersResponseSchema, "/api/members"),
  });
  const owners =
    people.data?.members.filter(
      (m) => m.role !== "guest" && (m.status === "active" || m.status === "invited"),
    ) ?? [];
  const projects = me?.projects ?? [];
  const quarters = [
    ...new Set([
      addQuarters(initial.quarter, -1),
      initial.quarter,
      addQuarters(initial.quarter, 1),
    ]),
  ];

  const done = async (quarter: string) => {
    await queryClient.invalidateQueries({ queryKey: ["goals"] });
    await queryClient.invalidateQueries({ queryKey: queryKeys.weeklyReviews });
    await navigate({ to: "/goals", search: { quarter } });
  };
  const save = useMutation({
    mutationFn: () =>
      id
        ? api.put(goalResponseSchema, `/api/goals/${id}`, requestOf(form))
        : api.post(goalResponseSchema, "/api/goals", requestOf(form)),
    onSuccess: ({ goal }) => done(goal.quarter),
  });
  const archive = useMutation({
    mutationFn: () => api.post(okResponseSchema, `/api/goals/${id ?? ""}/archive`, {}),
    onSuccess: () => done(form.quarter),
  });

  const toggleProject = (projectId: string) =>
    set(
      "projectIds",
      form.projectIds.includes(projectId)
        ? form.projectIds.filter((p) => p !== projectId)
        : [...form.projectIds, projectId].slice(0, MAX_GOAL_PROJECTS),
    );
  const ready =
    form.title.trim().length > 0 &&
    (form.progressMode === "manual" ? form.manualPercent !== "" : form.projectIds.length > 0);

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) save.mutate();
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Goal</span>
        <input
          value={form.title}
          onChange={(e) => set("title", e.target.value)}
          className={field}
          maxLength={200}
          required
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Why it matters (Markdown works)</span>
        <textarea
          value={form.whyMd}
          onChange={(e) => set("whyMd", e.target.value)}
          rows={3}
          maxLength={10_000}
          className={cn(field, "py-2 leading-normal")}
        />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={fieldLabel}>Quarter</span>
          <select
            value={form.quarter}
            onChange={(e) => set("quarter", e.target.value)}
            className={field}
          >
            {quarters.map((q) => (
              <option key={q} value={q}>
                {formatQuarter(q)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={fieldLabel}>Status</span>
          <select
            value={form.status}
            onChange={(e) => set("status", e.target.value as GoalStatus)}
            className={field}
          >
            {GOAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {GOAL_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Owner</span>
        <select
          value={form.ownerMemberId}
          onChange={(e) => set("ownerMemberId", e.target.value)}
          className={field}
        >
          <option value="">No one yet</option>
          {owners.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <fieldset className="flex flex-col gap-1.5">
        <legend className={cn(fieldLabel, "mb-1.5")}>Progress</legend>
        <div className="grid grid-cols-2 gap-2">
          {(
            [
              ["tasks", "From tasks"],
              ["manual", "Set by hand"],
            ] as const
          ).map(([mode, label]) => (
            <label
              key={mode}
              className={cn(
                "flex min-h-11 cursor-pointer items-center justify-center rounded-md border px-2 text-base font-semibold",
                form.progressMode === mode
                  ? "border-button bg-accent text-link"
                  : "border-border bg-background",
              )}
            >
              <input
                type="radio"
                name="progressMode"
                value={mode}
                checked={form.progressMode === mode}
                onChange={() => set("progressMode", mode)}
                className="sr-only"
              />
              {label}
            </label>
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          {form.progressMode === "tasks"
            ? "Approved tasks out of all tasks made this quarter in the branches below and the branches under them."
            : "You set how far along it is."}
        </p>
      </fieldset>
      {form.progressMode === "manual" && (
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>How far along, in percent</span>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            value={form.manualPercent}
            onChange={(e) => set("manualPercent", e.target.value)}
            className={cn(field, "w-28")}
          />
        </label>
      )}
      <fieldset className="flex flex-col gap-1.5">
        <legend className={cn(fieldLabel, "mb-1.5")}>
          Branches{form.progressMode === "manual" ? " (optional)" : ""}
        </legend>
        {projects.length === 0 ? (
          <p className="text-sm text-muted-foreground">No branches yet.</p>
        ) : (
          <div className="flex max-h-72 flex-col overflow-y-auto rounded-lg border border-border bg-card">
            {projects.map((project, index) => (
              <label
                key={project.id}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-3 px-3.5 py-2 text-base",
                  index > 0 && "border-t border-muted",
                )}
              >
                <input
                  type="checkbox"
                  checked={form.projectIds.includes(project.id)}
                  onChange={() => toggleProject(project.id)}
                  className="size-5 flex-none accent-[var(--button)]"
                />
                <span className="min-w-0 break-words">{project.name}</span>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {save.isError && <ErrorNote error={save.error} fallback="That didn't save. Try again." />}
      {archive.isError && (
        <ErrorNote error={archive.error} fallback="That didn't work. Try again." />
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={!ready || save.isPending}>
          {id ? "Save goal" : "Add goal"}
        </button>
        {id && !archiving && (
          <button type="button" className={secondary} onClick={() => setArchiving(true)}>
            Archive
          </button>
        )}
      </div>
      {id && archiving && (
        <div className={card}>
          <p className="text-base text-foreground">
            Archive this goal? It leaves the Goals page and frees its place. Past weekly reviews
            keep it.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              onClick={() => archive.mutate()}
              disabled={archive.isPending}
            >
              Archive goal
            </button>
            <button type="button" className={secondary} onClick={() => setArchiving(false)}>
              Keep it
            </button>
          </div>
        </div>
      )}
    </form>
  );
}
