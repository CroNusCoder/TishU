import {
  type AtRiskTask,
  type ProjectNode,
  formatDueIn,
  queryKeys,
  riskAdviceResponseSchema,
  riskReasonText,
  riskResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorNote } from "@/components/ErrorNote";
import { api } from "@/lib/api";
import { useAiAvailable } from "@/lib/ai";
import { branchIds } from "@/lib/map";
import { managesSomeProject, useMe, useTeamTimeZone } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 4.07: "At risk this week". No design file: built from the tokens and the Home cards. The list and the scores
// come from fixed rules on the server; the AI line is optional, asked for with a press, and changes nothing else.

export const riskQuery = {
  queryKey: queryKeys.risk,
  queryFn: () => api.get(riskResponseSchema, "/api/risk"),
};

/** The map's markers: for each project, how many of its tasks are at risk. Empty for anyone who can't see the radar. */
export function useRiskCounts(): Map<string, number> {
  const me = useMe();
  const query = useQuery({ ...riskQuery, enabled: managesSomeProject(me) });
  return new Map((query.data?.projects ?? []).map((p) => [p.projectId, p.count]));
}

/** Tasks at risk anywhere in a branch, for the map's marker. */
export function useBranchRisk() {
  const counts = useRiskCounts();
  return (node: ProjectNode) => branchIds(node).reduce((sum, id) => sum + (counts.get(id) ?? 0), 0);
}

/** The map's marker on a branch holding tasks at risk this week. Nothing when there are none. */
export function RiskPill({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span
      data-testid="map-risk"
      className="rounded-xs bg-warn-soft px-[7px] py-0.5 text-xs font-semibold text-warn"
    >
      <span className="sr-only">, </span>
      {count} at risk
    </span>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function ScoreBadge({ score }: { score: number }) {
  const high = score >= 60;
  return (
    <span
      title="Risk score out of 100, from fixed rules"
      className={cn(
        "flex-none rounded-md px-2 py-0.5 text-sm font-bold tabular-nums",
        high ? "bg-danger-soft text-danger" : "bg-warn-soft text-warn",
      )}
    >
      <span className="sr-only">Risk score </span>
      {score}
    </span>
  );
}

function RiskRow({
  task,
  now,
  timeZone,
  advice,
}: {
  task: AtRiskTask;
  now: number;
  timeZone: string;
  advice: string | undefined;
}) {
  return (
    <li data-testid="risk-task" className="flex flex-col gap-1.5 px-3.5 py-3">
      <div className="flex items-start justify-between gap-3">
        <Link
          to="/tasks/$id"
          params={{ id: task.id }}
          className="min-h-11 min-w-0 py-1 text-md leading-[1.35] font-semibold break-words text-foreground no-underline hover:text-foreground md:min-h-0"
        >
          {task.title}
        </Link>
        <ScoreBadge score={task.score} />
      </div>
      <div className="text-sm text-muted-foreground">
        {task.key} · {task.projectName} · {task.assigneeName ?? "No one"} ·{" "}
        <span className={task.dueAt < now ? "font-semibold text-danger" : undefined}>
          {formatDueIn(task.dueAt, now, timeZone)}
        </span>
      </div>
      <ul className="flex flex-col gap-0.5">
        {task.reasons.map((reason) => (
          <li key={reason.kind} className="text-base text-foreground">
            {riskReasonText(reason)}
          </li>
        ))}
      </ul>
      {advice && (
        <p data-testid="risk-advice" className="rounded-md bg-muted px-3 py-2 text-base">
          <span className="font-semibold">Suggested next step: </span>
          {advice}
        </p>
      )}
    </li>
  );
}

/**
 * The radar, for owners, admins and leads (their own branches only). Shows nothing to anyone else, so it can sit on
 * Home and on the weekly review without checking the role first.
 */
export function RiskRadar({ className }: { className?: string }) {
  const me = useMe();
  const timeZone = useTeamTimeZone();
  const shown = managesSomeProject(me);
  const query = useQuery({ ...riskQuery, enabled: shown });
  const aiOn = useAiAvailable(shown && (query.data?.tasks.length ?? 0) > 0);
  const advise = useMutation({
    mutationFn: (taskIds: string[]) =>
      api.post(riskAdviceResponseSchema, "/api/ai/risk-advice", { taskIds }),
  });
  if (!shown) return null;
  const data = query.data;
  const now = query.dataUpdatedAt;
  const adviceFor = new Map((advise.data?.advice ?? []).map((a) => [a.taskId, a.sentence]));

  return (
    <section
      data-testid="risk-radar"
      aria-labelledby="risk-radar-title"
      className={cn("flex flex-col gap-2.5", className)}
    >
      <div className="flex items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="risk-radar-title" className="text-sm font-semibold text-warn">
            At risk this week
          </h2>
          {data && data.total > 0 && (
            <p className="text-sm text-muted-foreground">
              {plural(data.total, "task looks", "tasks look")} likely to slip
              {data.total > data.tasks.length ? `; the ${data.tasks.length} most likely` : ""}.
            </p>
          )}
        </div>
        {aiOn && data && data.tasks.length > 0 && !advise.data && (
          <button
            type="button"
            onClick={() => advise.mutate(data.tasks.map((t) => t.id))}
            disabled={advise.isPending}
            className="flex min-h-11 flex-none cursor-pointer items-center rounded-md border border-border bg-card px-3 text-sm font-semibold text-foreground disabled:cursor-default disabled:opacity-60"
          >
            {advise.isPending ? "Thinking…" : "Suggest next steps"}
          </button>
        )}
      </div>
      {query.isError && (
        <ErrorNote
          error={query.error}
          fallback="Couldn't load the risk radar. Reload to try again."
        />
      )}
      {advise.isError && (
        <ErrorNote error={advise.error} fallback="Couldn't get suggestions. Try again later." />
      )}
      {data && data.tasks.length === 0 && (
        <p
          data-testid="risk-empty"
          className="rounded-lg border border-border bg-card px-3.5 py-3 text-base text-muted-foreground"
        >
          Nothing looks likely to slip this week.
        </p>
      )}
      {data && data.tasks.length > 0 && (
        <ul className="flex flex-col divide-y divide-muted rounded-lg border border-border bg-card">
          {data.tasks.map((task) => (
            <RiskRow
              key={task.id}
              task={task}
              now={now}
              timeZone={timeZone}
              advice={adviceFor.get(task.id)}
            />
          ))}
        </ul>
      )}
      {advise.data && advise.data.advice.length === 0 && (
        <p className="text-sm text-muted-foreground">No suggestions this time.</p>
      )}
    </section>
  );
}
