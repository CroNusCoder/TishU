import {
  can,
  type Decision,
  decisionResponseSchema,
  decisionsResponseSchema,
  type EditDecisionRequest,
  formatDecisionDay,
  formatZonedDateTime,
  queryKeys,
  type RecordDecisionRequest,
  taskDetailSchema,
  teamResponseSchema,
  zonedDay,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { BackIcon, PlusIcon } from "@/components/icons";
import { Markdown } from "@/components/Markdown";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { actorOf, useCan, useMe, useTeamTimeZone } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 3.04: the decision log. No design file: built from the tokens and the Goals screens.

const card = "flex flex-col gap-2.5 rounded-lg border border-border bg-card p-4";
const muted = "text-base text-muted-foreground";
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const sectionLabel = "text-sm font-semibold text-muted-foreground";
const field =
  "min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-button px-4 text-md font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground no-underline hover:text-foreground disabled:cursor-default disabled:opacity-60";
const page = "flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10";

type Filter = { projectId?: string; taskId?: string };

const decisionsQuery = (filter: Filter = {}) => {
  const params = new URLSearchParams();
  if (filter.projectId) params.set("projectId", filter.projectId);
  if (filter.taskId) params.set("taskId", filter.taskId);
  const query = params.toString();
  return {
    queryKey: queryKeys.decisions(filter),
    queryFn: () =>
      api.get(decisionsResponseSchema, query ? `/api/decisions?${query}` : "/api/decisions"),
  };
};

const decisionQuery = (id: string) => ({
  queryKey: queryKeys.decision(id),
  queryFn: () => api.get(decisionResponseSchema, `/api/decisions/${id}`),
});

export function ReplacedBadge() {
  return (
    <span className="flex-none rounded-md bg-muted px-2 py-0.5 text-sm font-semibold text-foreground">
      Replaced
    </span>
  );
}

function metaLine(decision: Decision) {
  return [
    `${decision.decidedBy.name} · ${formatDecisionDay(decision.decidedOn)}`,
    decision.project?.name ?? "Whole team",
  ].join(" · ");
}

function DecisionCard({ decision }: { decision: Decision }) {
  return (
    <li className={card} data-testid="decision">
      <div className="flex items-center justify-between gap-3">
        <h2 className="min-w-0 text-md font-semibold break-words">
          <Link
            to="/decisions/$id"
            params={{ id: decision.id }}
            className="flex min-h-11 items-center text-foreground no-underline hover:underline"
          >
            {decision.title}
          </Link>
        </h2>
        {decision.superseded && <ReplacedBadge />}
      </div>
      <p className="text-sm text-muted-foreground">{metaLine(decision)}</p>
      <div className={cn("text-base text-foreground", decision.superseded && "opacity-80")}>
        <Markdown source={decision.decisionMd} />
      </div>
      {decision.supersededBy && (
        <p className="text-sm text-muted-foreground">
          Replaced by{" "}
          <Link
            to="/decisions/$id"
            params={{ id: decision.supersededBy.id }}
            className="font-semibold text-link"
          >
            {decision.supersededBy.title}
          </Link>
        </p>
      )}
    </li>
  );
}

/** `/decisions`: what the team decided, newest first. */
export function DecisionsScreen({ projectId }: { projectId?: string }) {
  const me = useMe();
  const decisions = useQuery(decisionsQuery({ projectId }));
  const data = decisions.data;
  const projectName = projectId ? me?.projects.find((p) => p.id === projectId)?.name : undefined;

  return (
    <div className={page}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title font-bold tracking-[-0.02em]">Decisions</h1>
        {data?.canRecord && (
          <Link to="/decisions/new" search={{ projectId }} className={primary}>
            <PlusIcon size={18} />
            Record a decision
          </Link>
        )}
      </div>
      <p className={cn(muted, "max-w-3xl")}>
        {projectName ? (
          <>
            Decisions in <b className="font-semibold text-foreground">{projectName}</b>.{" "}
            <Link to="/decisions" className="font-semibold text-link">
              See all decisions
            </Link>
          </>
        ) : (
          "What the team decided and why. A decision can be corrected for 24 hours; after that, a newer decision replaces it."
        )}
      </p>

      {decisions.isPending && <ListSkeleton className="max-w-3xl" />}
      {decisions.isError && (
        <ErrorNote
          error={decisions.error}
          fallback="We couldn't load the decisions. Reload to try again."
        />
      )}
      {data && data.decisions.length === 0 && (
        <p className={cn(muted, "max-w-3xl")} data-testid="decisions-empty">
          {data.canRecord
            ? "No decisions recorded yet. Write one down the next time the team settles something."
            : "No decisions recorded yet."}
        </p>
      )}
      {data && data.decisions.length > 0 && (
        <ul className="flex max-w-3xl flex-col gap-3">
          {data.decisions.map((decision) => (
            <DecisionCard key={decision.id} decision={decision} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** `/decisions/$id`: one decision, with what it replaced and what replaced it. */
export function DecisionScreen({ id }: { id: string }) {
  const query = useQuery(decisionQuery(id));
  const timeZone = useTeamTimeZone();
  const decision = query.data?.decision;

  return (
    <div className={page}>
      <div className="flex items-center gap-2">
        <Link
          to="/decisions"
          aria-label="Back to decisions"
          className="flex size-11 flex-none items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="min-w-0 text-title font-bold tracking-[-0.02em] break-words">
          {decision?.title ?? "Decision"}
        </h1>
      </div>
      {query.isPending && <ListSkeleton className="max-w-2xl" />}
      {query.isError && (
        <ErrorNote
          error={query.error}
          fallback="We couldn't load that decision. Reload to try again."
        />
      )}
      {decision && (
        <div className="flex max-w-2xl flex-col gap-4">
          {decision.superseded && (
            <p
              className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-3.5 text-base text-foreground"
              data-testid="decision-replaced"
            >
              <ReplacedBadge />
              {decision.supersededBy ? (
                <span>
                  A newer decision replaced this one:{" "}
                  <Link
                    to="/decisions/$id"
                    params={{ id: decision.supersededBy.id }}
                    className="font-semibold text-link"
                  >
                    {decision.supersededBy.title}
                  </Link>
                </span>
              ) : (
                <span>A newer decision replaced this one.</span>
              )}
            </p>
          )}
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-base">
            <dt className="text-muted-foreground">Decided by</dt>
            <dd className="text-foreground">{decision.decidedBy.name}</dd>
            <dt className="text-muted-foreground">On</dt>
            <dd className="text-foreground">{formatDecisionDay(decision.decidedOn)}</dd>
            <dt className="text-muted-foreground">Where</dt>
            <dd className="break-words text-foreground">
              {decision.project?.name ?? "The whole team"}
            </dd>
            {decision.task && (
              <>
                <dt className="text-muted-foreground">Task</dt>
                <dd className="break-words">
                  <Link
                    to="/tasks/$id"
                    params={{ id: decision.task.id }}
                    className="font-semibold text-link"
                  >
                    {decision.task.key} · {decision.task.title}
                  </Link>
                </dd>
              </>
            )}
          </dl>
          <section className={card}>
            <h2 className={sectionLabel}>The decision</h2>
            <Markdown source={decision.decisionMd} className="text-base text-foreground" />
          </section>
          {decision.whyMd && (
            <section className={card}>
              <h2 className={sectionLabel}>Why</h2>
              <Markdown source={decision.whyMd} className="text-base text-foreground" />
            </section>
          )}
          {decision.supersedes && (
            <p className="text-base text-muted-foreground" data-testid="decision-replaces">
              This replaced{" "}
              <Link
                to="/decisions/$id"
                params={{ id: decision.supersedes.id }}
                className="font-semibold text-link"
              >
                {decision.supersedes.title}
              </Link>
              .
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Recorded by {decision.createdByName},{" "}
            {formatZonedDateTime(decision.createdAt, timeZone)}.{" "}
            {decision.canEdit
              ? `It can be corrected until ${formatZonedDateTime(decision.editableUntil, timeZone)}.`
              : "It can't be changed now. To change it, record a newer decision that replaces it."}
          </p>
          {(decision.canEdit || decision.canSupersede) && (
            <div className="flex flex-wrap gap-2">
              {decision.canEdit && (
                <Link to="/decisions/$id/edit" params={{ id: decision.id }} className={secondary}>
                  Correct it
                </Link>
              )}
              {decision.canSupersede && (
                <Link
                  to="/decisions/new"
                  search={{ supersedes: decision.id }}
                  className={secondary}
                >
                  Replace with a newer decision
                </Link>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type FormState = {
  title: string;
  decisionMd: string;
  whyMd: string;
  decidedBy: string;
  decidedOn: string;
  /** "" for the whole team. */
  projectId: string;
};

/** The first line of a comment, without Markdown marks, as a starting title. */
function titleFrom(text: string) {
  const line = (text.split("\n").find((l) => l.trim() !== "") ?? "")
    .replace(/[*_`#>[\]]/g, "")
    .trim();
  return line.length > 120 ? `${line.slice(0, 117).trimEnd()}...` : line;
}

type Start = {
  id?: string;
  projectId?: string;
  taskId?: string;
  commentId?: string;
  supersedes?: string;
};

/** `/decisions/new` (from the Decisions page, a task, a comment, or to replace one) and `/decisions/$id/edit`. */
export function DecisionFormScreen(start: Start) {
  const me = useMe();
  const timeZone = useTeamTimeZone();
  const existing = useQuery({ ...decisionQuery(start.id ?? ""), enabled: Boolean(start.id) });
  const older = useQuery({
    ...decisionQuery(start.supersedes ?? ""),
    enabled: !start.id && Boolean(start.supersedes),
  });
  const task = useQuery({
    queryKey: queryKeys.task(start.taskId ?? ""),
    queryFn: () => api.get(taskDetailSchema, `/api/tasks/${start.taskId ?? ""}`),
    enabled: !start.id && Boolean(start.taskId),
  });

  const loading =
    (start.id && existing.isPending) ||
    (!start.id && start.supersedes && older.isPending) ||
    (!start.id && start.taskId && task.isPending) ||
    !me;
  const failed = existing.error ?? older.error ?? task.error;

  let initial: FormState | null = null;
  let fixedPlace: string | null = null;
  let taskId: string | null = null;
  let supersedesId: string | null = null;
  // Fixed when the screen opens, so the default day doesn't change under them.
  const [openedAt] = useState(() => Date.now());
  const today = zonedDay(openedAt, timeZone);
  if (!loading && !failed && me) {
    const blank: FormState = {
      title: "",
      decisionMd: "",
      whyMd: "",
      decidedBy: me.member.id,
      decidedOn: today,
      projectId: start.projectId ?? "",
    };
    if (start.id && existing.data) {
      const d = existing.data.decision;
      initial = {
        title: d.title,
        decisionMd: d.decisionMd,
        whyMd: d.whyMd,
        decidedBy: d.decidedBy.id,
        decidedOn: d.decidedOn,
        projectId: d.project?.id ?? "",
      };
      fixedPlace = d.task
        ? `${d.task.key} · ${d.task.title}`
        : (d.project?.name ?? "The whole team");
    } else if (start.supersedes && older.data) {
      const d = older.data.decision;
      supersedesId = d.id;
      taskId = d.task?.id ?? null;
      initial = {
        ...blank,
        title: d.title,
        decisionMd: d.decisionMd,
        whyMd: d.whyMd,
        projectId: d.project?.id ?? "",
      };
      fixedPlace = d.project?.name ?? "The whole team";
    } else if (start.taskId && task.data) {
      const t = task.data;
      const comment = t.comments.find((c) => c.id === start.commentId);
      taskId = t.id;
      initial = {
        ...blank,
        projectId: t.projectId,
        ...(comment && {
          title: titleFrom(comment.body),
          decisionMd: comment.body,
          decidedBy: comment.authorId,
          decidedOn: zonedDay(comment.createdAt, timeZone),
        }),
      };
      fixedPlace = `${t.key} · ${t.title}`;
    } else {
      initial = blank;
    }
  }

  const heading = start.id
    ? "Correct a decision"
    : start.supersedes
      ? "Replace a decision"
      : "Record a decision";
  return (
    <div className={page}>
      <div className="flex items-center gap-2">
        <Link
          to={start.id ? "/decisions/$id" : "/decisions"}
          params={{ id: start.id ?? "" }}
          aria-label="Back"
          className="flex size-11 flex-none items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="text-title font-bold tracking-[-0.02em]">{heading}</h1>
      </div>
      {loading && !failed && <ListSkeleton className="max-w-xl" />}
      {failed && (
        <ErrorNote error={failed} fallback="We couldn't load that. Reload to try again." />
      )}
      {initial && (
        <DecisionForm
          id={start.id}
          initial={initial}
          fixedPlace={fixedPlace}
          taskId={taskId}
          supersedesId={supersedesId}
          fromComment={Boolean(start.commentId) && !start.id}
        />
      )}
    </div>
  );
}

function DecisionForm({
  id,
  initial,
  fixedPlace,
  taskId,
  supersedesId,
  fromComment,
}: {
  id?: string;
  initial: FormState;
  fixedPlace: string | null;
  taskId: string | null;
  supersedesId: string | null;
  fromComment: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe();
  const actor = actorOf(me);
  const [form, setForm] = useState(initial);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((was) => ({ ...was, [key]: value }));

  const team = useQuery({
    queryKey: queryKeys.team,
    queryFn: () => api.get(teamResponseSchema, "/api/team"),
  });
  const people = (team.data?.members ?? []).filter((m) => m.role !== "guest");
  // Whoever decided may have left since: keep them as a choice rather than quietly changing the name.
  const decidedByMissing = team.data && !people.some((m) => m.id === form.decidedBy);
  const places = [
    ...(actor && can(actor, "record_decision", { projectId: null })
      ? [{ id: "", name: "The whole team" }]
      : []),
    ...(me?.projects ?? []).filter(
      (p) => actor !== null && can(actor, "record_decision", { projectId: p.id }),
    ),
  ];

  const save = useMutation({
    mutationFn: () => {
      const fields: EditDecisionRequest = {
        title: form.title,
        decisionMd: form.decisionMd,
        whyMd: form.whyMd,
        decidedBy: form.decidedBy,
        decidedOn: form.decidedOn,
      };
      if (id) return api.put(decisionResponseSchema, `/api/decisions/${id}`, fields);
      const body: RecordDecisionRequest = {
        ...fields,
        projectId: form.projectId || null,
        taskId,
        supersedesId,
      };
      return api.post(decisionResponseSchema, "/api/decisions", body);
    },
    onSuccess: async ({ decision }) => {
      await queryClient.invalidateQueries({ queryKey: ["decisions"] });
      await navigate({ to: "/decisions/$id", params: { id: decision.id } });
    },
  });

  const ready =
    form.title.trim() !== "" &&
    form.decisionMd.trim() !== "" &&
    form.decidedBy !== "" &&
    form.decidedOn !== "" &&
    (fixedPlace !== null || places.some((p) => p.id === form.projectId));

  return (
    <form
      className="flex max-w-xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) save.mutate();
      }}
    >
      {fromComment && (
        <p className="rounded-md bg-accent p-3.5 text-base text-foreground">
          Filled in from the comment. Check the words before you save.
        </p>
      )}
      {supersedesId && (
        <p className="rounded-md bg-accent p-3.5 text-base text-foreground">
          The old decision stays in the log, marked as replaced by this one.
        </p>
      )}
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>What was decided, in a few words</span>
        <input
          value={form.title}
          onChange={(e) => set("title", e.target.value)}
          className={field}
          maxLength={200}
          required
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>The decision (Markdown works)</span>
        <textarea
          value={form.decisionMd}
          onChange={(e) => set("decisionMd", e.target.value)}
          rows={4}
          maxLength={5000}
          required
          className={cn(field, "py-2 leading-normal")}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Why (optional)</span>
        <textarea
          value={form.whyMd}
          onChange={(e) => set("whyMd", e.target.value)}
          rows={3}
          maxLength={5000}
          className={cn(field, "py-2 leading-normal")}
        />
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={fieldLabel}>Decided by</span>
          <select
            value={form.decidedBy}
            onChange={(e) => set("decidedBy", e.target.value)}
            className={field}
          >
            {decidedByMissing && <option value={form.decidedBy}>Someone who has left</option>}
            {people.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={fieldLabel}>Decided on</span>
          <input
            type="date"
            value={form.decidedOn}
            onChange={(e) => set("decidedOn", e.target.value)}
            className={field}
            required
          />
        </label>
      </div>
      {fixedPlace !== null ? (
        <div className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Where</span>
          <span className="text-base break-words text-foreground" data-testid="decision-place">
            {fixedPlace}
          </span>
        </div>
      ) : (
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Where</span>
          <select
            value={form.projectId}
            onChange={(e) => set("projectId", e.target.value)}
            className={field}
          >
            {!places.some((p) => p.id === form.projectId) && (
              <option value={form.projectId} disabled>
                Pick where it belongs
              </option>
            )}
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="text-sm text-muted-foreground">
            Everyone who can see this project can read it. A decision for the whole team is read by
            everyone.
          </span>
        </label>
      )}
      {save.isError && <ErrorNote error={save.error} fallback="That didn't save. Try again." />}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={!ready || save.isPending}>
          {id ? "Save correction" : "Record decision"}
        </button>
      </div>
      {!id && (
        <p className="text-sm text-muted-foreground">
          You can correct it for 24 hours. After that it stays as written.
        </p>
      )}
    </form>
  );
}

/** A short list for a task or a project's side panel. */
function DecisionList({ decisions }: { decisions: Decision[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {decisions.map((decision) => (
        <li key={decision.id} data-testid="decision-item">
          <Link
            to="/decisions/$id"
            params={{ id: decision.id }}
            className="flex min-h-11 flex-col justify-center gap-0.5 rounded-md bg-background px-3 py-2 no-underline"
          >
            <span className="flex items-start justify-between gap-2">
              <span className="min-w-0 text-base font-semibold break-words text-foreground">
                {decision.title}
              </span>
              {decision.superseded && <ReplacedBadge />}
            </span>
            <span className="text-sm text-muted-foreground">
              {decision.decidedBy.name} · {formatDecisionDay(decision.decidedOn)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The decisions made on a task, on its page. */
export function TaskDecisions({ taskId, projectId }: { taskId: string; projectId: string }) {
  const me = useMe();
  const actor = actorOf(me);
  const sees = actor !== null && can(actor, "see_decisions");
  const decisions = useQuery({ ...decisionsQuery({ taskId }), enabled: sees });
  const canRecord = actor !== null && can(actor, "record_decision", { projectId });
  const list = decisions.data?.decisions ?? [];
  if (!decisions.data || (list.length === 0 && !canRecord)) return null;
  return (
    <section className="flex flex-col gap-2.5" aria-labelledby="task-decisions">
      <div className="flex items-center justify-between gap-2">
        <h2 id="task-decisions" className="text-md font-semibold">
          Decisions
        </h2>
        {canRecord && (
          <Link
            to="/decisions/new"
            search={{ taskId }}
            className="flex min-h-11 items-center px-1 text-base font-semibold text-link"
          >
            Record a decision
          </Link>
        )}
      </div>
      {list.length === 0 ? (
        <p className="text-base text-muted-foreground">No decisions on this task yet.</p>
      ) : (
        <DecisionList decisions={list} />
      )}
    </section>
  );
}

/** The newest decisions in a project, for the map's side panel. */
export function ProjectDecisions({ projectId }: { projectId: string }) {
  const sees = useCan("see_decisions");
  const decisions = useQuery({ ...decisionsQuery({ projectId }), enabled: sees });
  const list = decisions.data?.decisions ?? [];
  const current = list.filter((d) => !d.superseded).slice(0, 3);
  if (!sees) return null;
  return (
    <div className="flex flex-col gap-2" data-testid="map-decisions">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm font-semibold text-muted-foreground">Decisions</div>
        {list.length > 0 && (
          <Link
            to="/decisions"
            search={{ projectId }}
            className="flex min-h-11 items-center text-sm font-semibold text-link"
          >
            See all {list.length}
          </Link>
        )}
      </div>
      {decisions.data && current.length === 0 && (
        <div className="text-base text-muted-foreground">No decisions recorded here yet.</div>
      )}
      {current.length > 0 && <DecisionList decisions={current} />}
    </div>
  );
}
