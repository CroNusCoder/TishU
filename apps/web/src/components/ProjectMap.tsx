import {
  addDays,
  can,
  type Checkin,
  COMPARE_DAYS,
  formatZonedTime,
  formatZonedWeekdayDay,
  HEALTH_LABELS,
  HEALTH_LEVELS,
  healthText,
  idResponseSchema,
  listTasksResponseSchema,
  type ProjectNode,
  projectTreeResponseSchema,
  queryKeys,
  type TaskSummary,
  zonedDay,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { todayQuery } from "@/lib/checkins";
import { ProjectDecisions } from "@/components/Decisions";
import { HealthDot } from "@/components/HealthDot";
import { RiskPill, useBranchRisk } from "@/components/RiskRadar";
import { OverlayList, overlaysQuery, OverlaySwitch } from "@/components/MapOverlays";
import { type OverlayChoice, type OverlayMark, overlayMarks } from "@/lib/map-overlays";
import { HistoryControls, historyQuery } from "@/components/MapHistory";
import {
  changesText,
  compareMarks,
  dayLabel,
  type PastProject,
  sliderDays,
  treeOnDay,
  weekChanges,
} from "@/lib/map-history";
import { BackIcon, ChevronRightIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import {
  ancestors,
  boxPeopleLine,
  branchIds,
  type BranchSummary,
  flatten,
  HEALTH_PANEL,
  NEXT_TEXT,
  notOnProjectText,
  openAtFirst,
  siblingsOf,
  STATUS_LABELS,
  STATUS_PILL,
  summarise,
} from "@/lib/map";
import { actorOf, useMe, managesTeam, useTeamTimeZone } from "@/lib/me";
import { DUE_CHIP, DUE_TEXT, dueText, dueTone, STATUS_LABELS as TASK_STATUS } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

// React Flow is a large download that phones never use.
const MapCanvas = lazy(() => import("@/components/MapCanvas"));

const LAPTOP = "(min-width: 768px)";

function useIsLaptop() {
  const [matches, setMatches] = useState(() => matchMedia(LAPTOP).matches);
  useEffect(() => {
    const query = matchMedia(LAPTOP);
    const change = () => setMatches(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return matches;
}

const legend = [
  { label: "Overdue", color: "text-danger" },
  { label: "Today", color: "text-warn" },
  { label: "Later", color: "text-muted-foreground" },
  { label: "Done", color: "text-ok" },
];

function Legend() {
  // Worst first, as that's what people scan for.
  const levels = [...HEALTH_LEVELS].reverse();
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Branch health">
        {levels.map((level) => (
          <span key={level} className="inline-flex items-center gap-1.5">
            <HealthDot level={level} labelled={false} />
            {HEALTH_LABELS[level]}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Deadlines">
        {legend.map(({ label, color }) => (
          <span key={label}>
            <span aria-hidden="true" className={cn("font-bold", color)}>
              ●
            </span>{" "}
            {label}
          </span>
        ))}
      </div>
    </div>
  );
}

function PanelTask({ task, now }: { task: TaskSummary; now: number }) {
  const done = task.status === "done";
  return (
    <Link
      to="/tasks/$id"
      params={{ id: task.id }}
      data-testid="map-task"
      className="flex flex-col gap-2 rounded-md border border-border px-3.5 py-3 text-foreground no-underline hover:text-foreground"
    >
      <span className="flex items-start justify-between gap-2.5">
        <span
          className={cn("text-base leading-[1.4] font-semibold", done && "text-muted-foreground")}
        >
          {task.title}
        </span>
        <span className="flex-none rounded-xs bg-background px-[7px] py-0.5 text-xs font-semibold text-secondary-foreground">
          {TASK_STATUS[task.status]}
        </span>
      </span>
      <span className="flex items-center justify-between gap-2.5 text-sm">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
          {task.assigneeName && <Avatar name={task.assigneeName} size={22} />}
          <span className="truncate">
            {task.assigneeName ?? "Nobody yet"} · {task.projectName}
          </span>
        </span>
        <span
          className={cn(
            "flex-none rounded-xs px-[7px] py-0.5 font-semibold",
            DUE_CHIP[dueTone(task, now)],
          )}
        >
          {dueText(task, now, { short: true, plainDone: true })}
        </span>
      </span>
    </Link>
  );
}

function SidePanel({
  project,
  summary,
  roots,
  now,
  canReorder,
  onMove,
  allCheckins,
  pastDay,
}: {
  allCheckins: Checkin[];
  /** Step 3.07: the past day the colour and counts come from, or null for today. */
  pastDay: string | null;
  project: ProjectNode;
  summary: BranchSummary | undefined;
  roots: ProjectNode[];
  now: number;
  canReorder: boolean;
  onMove: (direction: -1 | 1) => void;
}) {
  const timeZone = useTeamTimeZone();
  const crumbs = ancestors(roots, project.id);
  const siblings = siblingsOf(roots, project.id);
  const position = siblings.findIndex((sibling) => sibling.id === project.id);
  const people = summary?.people ?? [];
  const tasks = summary?.tasks ?? [];
  const inBranch = new Set(branchIds(project));
  const checkins = allCheckins.filter((checkin) => inBranch.has(checkin.projectId));
  const label = "text-sm font-semibold text-muted-foreground";

  return (
    <aside
      aria-label={`${project.name} details`}
      className="flex w-[340px] flex-none flex-col gap-[18px] overflow-y-auto rounded-xl border border-border bg-card p-5 min-[1500px]:w-[496px] min-[1500px]:p-6"
    >
      <div className="flex flex-col gap-1.5">
        <div className="text-sm text-muted-foreground">
          {crumbs.length > 0 ? crumbs.join(" › ") : "Everything"}
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="text-[24px] font-bold tracking-[-0.01em]">{project.name}</h2>
          <span
            className={cn(
              "rounded-xs px-2 py-[3px] text-xs font-semibold",
              STATUS_PILL[project.status],
            )}
          >
            {STATUS_LABELS[project.status]}
          </span>
        </div>
        <div className="text-base text-muted-foreground">
          {project.ownerName ? (
            <>
              In charge: <b className="font-semibold text-foreground">{project.ownerName}</b>
            </>
          ) : (
            "No one is in charge of this yet."
          )}
        </div>
      </div>

      {pastDay && (
        <p data-testid="map-past-note" className="rounded-md bg-accent p-3.5 text-base text-link">
          Colour and counts from {dayLabel(pastDay)}. People, check-ins and tasks below are today’s.
        </p>
      )}

      <div
        data-testid="map-health"
        className={cn("flex flex-col gap-1 rounded-md p-3.5", HEALTH_PANEL[project.health.level])}
      >
        <span className="inline-flex items-center gap-2 text-sm font-bold">
          <HealthDot level={project.health.level} labelled={false} />
          {HEALTH_LABELS[project.health.level]}
        </span>
        <span className="text-base leading-snug">
          {healthText(project.health, (at) => formatZonedWeekdayDay(at, timeZone))}
        </span>
      </div>

      {project.onePersonOnly && (
        <p
          data-testid="map-one-person"
          className="rounded-md bg-warn-soft p-3.5 text-base text-warn"
        >
          Only one person works on this. If they're away, nobody else knows it.
        </p>
      )}

      <div className="grid grid-cols-3 gap-2.5">
        <div className="flex flex-col gap-0.5 rounded-md bg-background p-3">
          <span className="text-[22px] font-bold">{project.open}</span>
          <span className="text-sm text-muted-foreground">Open</span>
        </div>
        <div className="flex flex-col gap-0.5 rounded-md bg-danger-soft p-3 text-danger">
          <span className="text-[22px] font-bold">{project.overdue}</span>
          <span className="text-sm">Overdue</span>
        </div>
        <div className="flex flex-col gap-0.5 rounded-md bg-ok-soft p-3 text-ok">
          <span className="text-[22px] font-bold">{project.done}</span>
          <span className="text-sm">Done</span>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className={label}>People on this</div>
        {people.length === 0 ? (
          <div className="text-base text-muted-foreground">No one is assigned here yet.</div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {people.map((person) => (
              <span
                key={person.id}
                className="inline-flex h-9 items-center gap-2 rounded-sm bg-background pr-3 pl-1 text-base font-semibold"
              >
                <Avatar name={person.name} size={28} className="rounded-[10px]" />
                {person.name}{" "}
                <span className="font-medium text-muted-foreground">
                  · {person.open > 0 ? `${person.open} open` : "all done"}
                </span>
              </span>
            ))}
          </div>
        )}
      </div>

      {project.toReview > 0 && (
        <p
          data-testid="map-to-review"
          className="rounded-md bg-background px-3.5 py-3 text-base font-semibold text-foreground"
        >
          {project.toReview === 1
            ? "1 task handed in, waiting for review"
            : `${project.toReview} tasks handed in, waiting for review`}
        </p>
      )}

      <ProjectDecisions projectId={project.id} />

      {!project.canContribute && (
        <p
          data-testid="map-not-on"
          className="rounded-md bg-background p-3.5 text-base text-muted-foreground"
        >
          {notOnProjectText(project)}
        </p>
      )}

      {project.canContribute && (
        <>
          <div className="flex flex-col gap-2">
            <div className={label}>Today’s check-ins</div>
            {checkins.length === 0 ? (
              <div className="text-base text-muted-foreground">No check-ins here today.</div>
            ) : (
              checkins.map((checkin) => (
                <div
                  key={checkin.memberId}
                  data-testid="map-checkin"
                  className="flex flex-col gap-1 rounded-md bg-background px-3 py-2.5 text-sm leading-normal break-words"
                >
                  <span>
                    <b className="font-semibold">{checkin.memberName}</b>{" "}
                    <span className="text-muted-foreground">
                      · {checkin.projectName} · {formatZonedTime(checkin.createdAt, timeZone)}
                    </span>
                  </span>
                  {checkin.done && <span>{checkin.done}</span>}
                  {checkin.blocked && (
                    <span className="font-semibold text-danger">Blocked: {checkin.blocked}</span>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="flex flex-col gap-2.5">
            <div className={label}>Tasks</div>
            {tasks.length === 0 ? (
              <div className="rounded-md border border-dashed border-control p-5 text-center text-base text-muted-foreground">
                Nothing assigned here yet.
              </div>
            ) : (
              tasks.map((task) => <PanelTask key={task.id} task={task} now={now} />)
            )}
          </div>
        </>
      )}

      {canReorder && siblings.length > 1 && (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={position <= 0}
            onClick={() => onMove(-1)}
            className="min-h-11 flex-1 cursor-pointer rounded-md border border-border bg-card text-sm font-semibold text-foreground disabled:opacity-50"
          >
            Move up
          </button>
          <button
            type="button"
            disabled={position === siblings.length - 1}
            onClick={() => onMove(1)}
            className="min-h-11 flex-1 cursor-pointer rounded-md border border-border bg-card text-sm font-semibold text-foreground disabled:opacity-50"
          >
            Move down
          </button>
        </div>
      )}

      {project.canContribute && (
        <Link
          to="/tasks/new"
          search={{ project: project.id }}
          className="mt-auto flex h-12 flex-none items-center justify-center rounded-md bg-button hover:bg-button-hover px-3 text-md font-semibold text-button-foreground no-underline hover:text-button-foreground"
        >
          + Assign a task in {project.name}
        </Link>
      )}
    </aside>
  );
}

/** The phone map: a list that folds open, with connecting lines. An opened project lists its tasks. */
function FoldList({
  roots,
  summaries,
  now,
}: {
  roots: ProjectNode[];
  summaries: Map<string, BranchSummary>;
  now: number;
}) {
  const firstOpen = useMemo(() => openAtFirst(roots), [roots]);
  const risk = useBranchRisk();
  const [changed, setChanged] = useState<Map<string, boolean>>(new Map());
  const isOpen = (id: string) => changed.get(id) ?? firstOpen.has(id);

  const rows: React.ReactNode[] = [];
  const walk = (node: ProjectNode, depth: number) => {
    const summary = summaries.get(node.id);
    // A project's own tasks. Those further down show under their own projects.
    const own = (summary?.tasks ?? []).filter((task) => task.projectId === node.id);
    const notOn = !node.canContribute && node.children.length === 0;
    const canOpen = node.children.length > 0 || own.length > 0 || notOn;
    const open = isOpen(node.id);

    rows.push(
      <div key={node.id} className="flex items-stretch" data-testid="map-row">
        <Guides depth={depth} />
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setChanged(new Map(changed).set(node.id, !open))}
          className={cn(
            "m-[3px] flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-left text-foreground",
            open && canOpen ? "border-accent bg-accent/30" : "border-border bg-card",
            !node.canContribute && "border-dashed",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "flex-none transition-transform",
              open && "rotate-90",
              !canOpen && "opacity-25",
            )}
          >
            <ChevronRightIcon size={16} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="flex flex-wrap items-center gap-1.5">
              <HealthDot level={node.health.level} labelled={false} />
              <b className={cn("font-bold", depth === 0 ? "text-[17px]" : "text-md")}>
                {node.name}
              </b>
              <span className="sr-only">{`, ${HEALTH_LABELS[node.health.level]}`}</span>
              <span
                className={cn(
                  "rounded-[5px] px-1.5 py-px text-tab font-semibold",
                  node.children.length > 0
                    ? "bg-muted text-secondary-foreground"
                    : STATUS_PILL[node.status],
                )}
              >
                {node.children.length > 0
                  ? `${node.children.length} projects`
                  : STATUS_LABELS[node.status]}
              </span>
              <RiskPill count={risk(node)} />
            </span>
            <span className="text-xs text-muted-foreground">
              {boxPeopleLine(node.ownerName, summary?.people ?? [])}
            </span>
            <span className={cn("text-xs font-semibold", NEXT_TEXT[summary?.next.tone ?? "none"])}>
              {summary?.next.text ?? "Nothing open"}
            </span>
          </span>
        </button>
      </div>,
    );
    if (!open) return;
    if (notOn) {
      rows.push(
        <div key={`${node.id}-not-on`} className="flex items-stretch">
          <Guides depth={depth + 1} />
          <p
            data-testid="map-not-on"
            className="m-[3px] min-w-0 flex-1 rounded-lg bg-background px-2.5 py-2 text-sm text-muted-foreground"
          >
            {notOnProjectText(node)}
          </p>
        </div>,
      );
    }
    for (const child of node.children) walk(child, depth + 1);
    for (const task of own) {
      const tone = dueTone(task, now);
      const done = task.status === "done";
      rows.push(
        <div key={task.id} className="flex items-stretch">
          <Guides depth={depth + 1} />
          <Link
            to="/tasks/$id"
            params={{ id: task.id }}
            data-testid="map-task"
            className="m-[3px] flex min-h-11 min-w-0 flex-1 items-start gap-2 rounded-lg bg-background px-2.5 py-2 text-foreground no-underline hover:text-foreground"
          >
            <span
              aria-hidden="true"
              className={cn(
                "mt-1.5 size-2 flex-none rounded-full",
                tone === "overdue"
                  ? "bg-danger"
                  : tone === "today"
                    ? "bg-warn"
                    : tone === "done"
                      ? "bg-ok"
                      : "bg-muted-foreground",
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
              <span
                className={cn(
                  "text-sm leading-[1.35] font-semibold",
                  done && "text-muted-foreground line-through",
                )}
              >
                {task.title}
              </span>
              <span className="text-xs text-muted-foreground">
                {task.assigneeName ?? "Nobody yet"} ·{" "}
                <span className={cn("font-semibold", DUE_TEXT[tone])}>
                  {dueText(task, now, { plainDone: true })}
                </span>
              </span>
            </span>
          </Link>
        </div>,
      );
    }
  };
  for (const root of roots) walk(root, 0);

  return (
    <div className="flex flex-col rounded-xl border border-border bg-card px-1 py-1.5">{rows}</div>
  );
}

function Guides({ depth }: { depth: number }) {
  if (depth === 0) return null;
  return (
    <>
      {Array.from({ length: depth }, (_, index) => (
        <span key={index} aria-hidden="true" className="relative w-[22px] flex-none">
          <span className="absolute top-0 bottom-0 left-[13px] w-0.5 bg-control" />
        </span>
      ))}
      <span aria-hidden="true" className="flex w-2.5 flex-none items-center">
        <span className="h-0.5 w-2.5 bg-control" />
      </span>
    </>
  );
}

export function ProjectMap() {
  const me = useMe();
  const actor = actorOf(me);
  const timeZone = useTeamTimeZone();
  const queryClient = useQueryClient();
  const isLaptop = useIsLaptop();
  const tree = useQuery({
    queryKey: queryKeys.projectTree,
    queryFn: () => api.get(projectTreeResponseSchema, "/api/projects/tree"),
  });
  const tasks = useQuery({
    queryKey: queryKeys.tasks("everyone"),
    queryFn: () => api.get(listTasksResponseSchema, "/api/tasks?scope=everyone"),
  });

  const today = useQuery({ ...todayQuery, enabled: isLaptop });

  // Step 3.06: one overlay at a time, read only while it's on.
  const seesOverlays = actor ? can(actor, "see_map_overlays") : false;
  const [overlay, setOverlay] = useState<OverlayChoice>("none");
  const overlays = useQuery({ ...overlaysQuery, enabled: seesOverlays && overlay !== "none" });
  const marks = useMemo(
    () => overlayMarks(overlay, overlays.data, overlays.dataUpdatedAt, timeZone),
    [overlay, overlays.data, overlays.dataUpdatedAt, timeZone],
  );

  const liveRoots = useMemo(() => tree.data?.roots ?? [], [tree.data]);

  // Step 3.07: the laptop map on a past day, and how it compares with the week before. Null is today.
  const seesHistory = isLaptop && (actor ? can(actor, "see_map_history") : false);
  const todayDay = useMemo(
    () => zonedDay(tree.dataUpdatedAt, timeZone),
    [tree.dataUpdatedAt, timeZone],
  );
  const [pastDay, setPastDay] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  const range = useQuery({
    ...historyQuery(addDays(todayDay, -1)),
    enabled: seesHistory && tree.isSuccess,
  });
  const dayData = useQuery({
    ...historyQuery(pastDay ?? todayDay),
    enabled: seesHistory && pastDay !== null,
  });
  const beforeDay = addDays(pastDay ?? todayDay, -COMPARE_DAYS);
  const before = useQuery({ ...historyQuery(beforeDay), enabled: seesHistory && compare });
  const roots = useMemo<PastProject[]>(
    () => (pastDay && dayData.data ? treeOnDay(liveRoots, dayData.data.nodes) : liveRoots),
    [pastDay, dayData.data, liveRoots],
  );
  const changes = useMemo(
    () => (compare && before.data?.taken ? weekChanges(roots, before.data.nodes) : null),
    [compare, before.data, roots],
  );
  const shownMarks = useMemo(
    () => (changes ? compareMarks(changes) : pastDay ? new Map<string, OverlayMark>() : marks),
    [changes, pastDay, marks],
  );
  const days = sliderDays(range.data?.oldestDay ?? null, todayDay);
  const historyNote =
    range.data && range.data.oldestDay === null
      ? "The map is saved once a day, just after midnight. Past days show up from tomorrow."
      : pastDay && dayData.data && !dayData.data.taken
        ? `The map wasn’t saved on ${dayLabel(pastDay)}.`
        : range.isError || dayData.isError || before.isError
          ? "Couldn’t load that day. Reload to try again."
          : null;
  const historyChanges = !compare
    ? null
    : before.data && !before.data.taken
      ? `There’s no saved map from ${dayLabel(beforeDay)} to compare with.`
      : changes
        ? changesText(changes, pastDay ?? todayDay)
        : null;
  const historyControls = seesHistory && tree.isSuccess && (
    <HistoryControls
      days={days}
      day={pastDay ?? todayDay}
      onDay={(day) => setPastDay(day === todayDay ? null : day)}
      compare={compare}
      onCompare={setCompare}
      note={historyNote}
      changes={historyChanges}
    />
  );
  // Overlays describe today, so they step aside while a past day is on the map.
  const overlaySwitch = seesOverlays && pastDay === null && (
    <OverlaySwitch value={overlay} onChange={setOverlay} />
  );
  const now = tasks.dataUpdatedAt;
  const summaries = useMemo(
    () => summarise(liveRoots, tasks.data?.tasks ?? [], now, timeZone),
    [liveRoots, tasks.data, now, timeZone],
  );

  const [pickedId, setPickedId] = useState<string | null>(null);
  const all = useMemo(() => flatten(roots), [roots]);
  // Starts on the first project this member can work in, which may be deep in the tree.
  const selected =
    all.find((node) => node.id === pickedId) ??
    all.find((node) => node.canContribute) ??
    all[0] ??
    null;
  const select = useCallback((id: string) => setPickedId(id), []);
  const dashedHint = all.some((node) => !node.canContribute) && (
    <div className="text-sm text-muted-foreground">Dashed boxes are projects you aren’t on.</div>
  );

  const canReorder = managesTeam(me);
  const reorder = useMutation({
    mutationFn: (order: string[]) =>
      Promise.all(
        order.map((id, sort) => api.patch(idResponseSchema, `/api/projects/${id}`, { sort })),
      ),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.projectTree }),
  });
  const move = (direction: -1 | 1) => {
    if (!selected) return;
    const order = siblingsOf(roots, selected.id).map((sibling) => sibling.id);
    const from = order.indexOf(selected.id);
    const to = from + direction;
    const other = order[to];
    if (other === undefined) return;
    order[to] = selected.id;
    order[from] = other;
    reorder.mutate(order);
  };

  const failed = tree.isError || tasks.isError;
  const empty = tree.data && roots.length === 0;
  // Members see only their own projects (step 1.15), so an empty map means they aren't on one yet.
  const emptyText =
    actor && !can(actor, "see_whole_map")
      ? "You aren’t on any project yet. An admin can add you to one."
      : "There are no projects yet.";

  if (!isLaptop) {
    return (
      <div className="flex flex-col">
        <header className="flex flex-col gap-1.5 px-5 pt-3 pb-2.5">
          <Link
            to="/"
            className="-ml-2 flex min-h-11 items-center gap-1 self-start px-2 text-md font-semibold no-underline"
          >
            <BackIcon size={20} />
            Home
          </Link>
          <h1 className="text-title font-bold tracking-[-0.02em]">Project map</h1>
          <div className="text-sm text-muted-foreground">
            Tap a project to open it and see who’s on what
          </div>
          {dashedHint}
          <Legend />
          {overlaySwitch}
        </header>
        <div className="px-4 pt-1.5 pb-6">
          {failed && (
            <p role="alert" className="text-sm text-danger">
              Couldn&apos;t load the map. Reload to try again.
            </p>
          )}
          {empty && <p className="text-base text-muted-foreground">{emptyText}</p>}
          {tree.isPending && <ListSkeleton rows={5} />}
          {overlay !== "none" && (
            <div className="pb-3">
              <OverlayList
                choice={overlay}
                data={overlays.data}
                now={overlays.dataUpdatedAt}
                timeZone={timeZone}
                failed={overlays.isError}
              />
            </div>
          )}
          {roots.length > 0 && <FoldList roots={roots} summaries={summaries} now={now} />}
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3 px-6 pt-7 pb-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="text-title font-bold tracking-[-0.02em]">
            {roots.length === 1 && roots[0] ? `${roots[0].name} project map` : "Project map"}
          </h1>
          <div className="text-md text-muted-foreground">
            Click any box to see who’s on it, what they’re doing and when it’s due
          </div>
          {dashedHint}
        </div>
        <Legend />
      </div>
      {historyControls}
      {overlaySwitch}
      {overlays.isError && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t load this overlay. Reload to try again.
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t load the map. Reload to try again.
        </p>
      )}
      {reorder.isError && (
        <ErrorNote error={reorder.error} fallback="Couldn't save the new order. Try again." />
      )}
      {tree.isPending && <ListSkeleton rows={5} />}
      {empty && <p className="text-base text-muted-foreground">{emptyText}</p>}
      {roots.length > 0 && (
        <div className="flex min-h-0 flex-1 gap-5">
          <div className="min-w-0 flex-1 overflow-hidden rounded-xl border border-border bg-background">
            <Suspense fallback={null}>
              <MapCanvas
                roots={roots}
                summaries={summaries}
                marks={shownMarks}
                past={pastDay !== null}
                selectedId={selected?.id ?? null}
                onSelect={select}
                canReorder={canReorder}
                onReorder={(order) => reorder.mutate(order)}
              />
            </Suspense>
          </div>
          {selected && (
            <SidePanel
              project={selected}
              summary={summaries.get(selected.id)}
              roots={roots}
              now={now}
              canReorder={canReorder}
              onMove={move}
              allCheckins={today.data?.feed ?? []}
              pastDay={pastDay}
            />
          )}
        </div>
      )}
    </div>
  );
}
