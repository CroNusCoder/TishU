import {
  formatDueIn,
  formatStreak,
  type Streak,
  formatZonedTime,
  formatZonedWeekdayDay,
  homeResponseSchema,
  queryKeys,
  type TaskSummary,
} from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { checkinSummary, todayQuery } from "@/lib/checkins";
import {
  BellIcon,
  CheckinIcon,
  ChevronRightIcon,
  ClockIcon,
  ProjectsIcon,
  SearchIcon,
} from "@/components/icons";
import {
  aboveStretch,
  Avatar,
  NewTaskButton,
  NewTaskFab,
  PromptChip,
  stretchedLink,
} from "@/components/TaskBits";
import { api } from "@/lib/api";
import { CapturedList } from "@/components/Capture";
import { WrapUpCards } from "@/components/Handover";
import { ShippedCardLink } from "@/components/Shipped";
import { ListSkeleton } from "@/components/Skeleton";
import { actorOf, managesTeam, useMe, useTeamTimeZone } from "@/lib/me";
import { unreadQuery } from "@/lib/notifications";
import { type CardAction, homeAction, useSetTaskStatus } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";
import { RiskRadar } from "@/components/RiskRadar";
import { SetupChecklist } from "@/components/SetupChecklist";

export const homeQuery = {
  queryKey: queryKeys.home,
  queryFn: () => api.get(homeResponseSchema, "/api/home"),
};

function HomeTask({
  task,
  due,
  color,
  action,
  onAction,
}: {
  task: TaskSummary;
  due: string;
  color: string;
  action: CardAction | null;
  onAction: (action: CardAction) => void;
}) {
  // The tick box marks it done. Work someone else checks gets a Hand in or Review button instead (step 1.13).
  const tick = action?.kind === "status" && action.status === "done" ? action : null;
  const open = action?.kind === "open" ? action : null;
  return (
    <div
      data-testid="home-task"
      data-card
      className="relative flex items-start gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      {/* The box is 24px as designed; the button around it makes the 44px target. */}
      {tick && (
        <button
          type="button"
          aria-label={`Mark done: ${task.title}`}
          onClick={() => onAction(tick)}
          className={cn(
            aboveStretch,
            "-m-2.5 flex size-11 flex-none cursor-pointer items-center justify-center",
          )}
        >
          <span className="mt-px size-6 rounded-md border-2 border-control bg-card" />
        </button>
      )}
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <Link
          to="/tasks/$id"
          params={{ id: task.id }}
          data-stretched
          className={cn(
            stretchedLink,
            "text-md leading-[1.35] font-semibold text-foreground no-underline hover:text-foreground",
          )}
        >
          {task.title}
        </Link>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground">
          {task.assigneeName && (
            <span className="inline-flex items-center gap-1.5">
              <Avatar name={task.assigneeName} />
              {task.assigneeName}
            </span>
          )}
          <span className={cn("inline-flex items-center gap-1 font-semibold", color)}>
            <ClockIcon size={14} />
            {due}
          </span>
        </div>
        {task.promptTitle && <PromptChip title={task.promptTitle} />}
      </div>
      {open && (
        <button
          type="button"
          aria-label={`${open.label}: ${task.title}`}
          onClick={() => onAction(open)}
          className={cn(
            aboveStretch,
            "min-h-11 flex-none cursor-pointer self-center rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground",
          )}
        >
          {open.label}
        </button>
      )}
    </div>
  );
}

const STATS = "flex flex-col gap-0.5 rounded-lg p-3";
const headerButton =
  "relative flex size-11 flex-none items-center justify-center rounded-md border border-border bg-card text-foreground hover:text-foreground";

/** Step 3.05: the streak shows only here and, from 2 days up, on the Team screen. Null when the team has them off. */
function CheckinCard({ streak }: { streak: Streak | null | undefined }) {
  const today = useQuery(todayQuery).data;
  return (
    <Link
      to="/checkin"
      className="flex min-h-11 items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-3 text-foreground no-underline hover:text-foreground"
    >
      <span className="flex size-9 flex-none items-center justify-center rounded-md bg-ok-soft text-ok">
        <CheckinIcon size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-base font-semibold">Daily check-in</span>
        <span className="text-sm text-muted-foreground">
          {today ? checkinSummary(today) : "\u00A0"}
        </span>
        {streak && (
          <span
            data-testid="home-streak"
            className={cn(
              "text-sm font-semibold",
              streak.days > 0 ? "text-ok" : "text-muted-foreground",
            )}
          >
            {streak.days > 0
              ? `Your streak: ${formatStreak(streak)}`
              : "Post today's check-in to start a streak"}
          </span>
        )}
      </span>
      <span className="flex-none text-muted-foreground">
        <ChevronRightIcon size={16} />
      </span>
    </Link>
  );
}

/** Tasks and interns both need a project, so a new team's admin starts here. */
function FirstProjectCard() {
  return (
    <Link
      to="/admin/projects"
      className="flex min-h-11 items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-3 text-foreground no-underline hover:text-foreground"
    >
      <span className="flex size-9 flex-none items-center justify-center rounded-md bg-accent text-link">
        <ProjectsIcon size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-base font-semibold">Create your first project</span>
        <span className="text-sm text-muted-foreground">
          Tasks and interns need a project to belong to.
        </span>
      </span>
      <span className="flex-none text-muted-foreground">
        <ChevronRightIcon size={16} />
      </span>
    </Link>
  );
}

function Bell() {
  const unread = useQuery(unreadQuery).data?.unread ?? 0;
  return (
    <Link
      to="/notifications"
      aria-label={unread > 0 ? `Notifications, ${unread} new` : "Notifications"}
      className={headerButton}
    >
      <BellIcon size={20} />
      {unread > 0 && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-sm bg-badge px-[5px] text-tab font-bold text-white"
        >
          {unread}
        </span>
      )}
    </Link>
  );
}

export function Home() {
  const me = useMe();
  const timeZone = useTeamTimeZone();
  const home = useQuery(homeQuery);
  const setStatus = useSetTaskStatus();
  const navigate = useNavigate();
  const actor = actorOf(me);
  const act = (task: TaskSummary, action: CardAction) => {
    if (action.kind === "status") setStatus.mutate({ id: task.id, status: action.status });
    else void navigate({ to: "/tasks/$id", params: { id: task.id }, hash: "review" });
  };
  const [openedAt] = useState(() => Date.now());
  // When the data arrived, so deadlines don't shift between renders.
  const now = home.dataUpdatedAt;
  const data = home.data;

  const sections = data && [
    {
      label: "To review",
      color: "text-link",
      tasks: data.toReview,
      due: (t: TaskSummary) =>
        t.dueAt === null ? "No deadline" : formatDueIn(t.dueAt, now, timeZone),
    },
    {
      label: "Overdue",
      color: "text-danger",
      tasks: data.overdue,
      due: (t: TaskSummary) => formatDueIn(t.dueAt ?? 0, now, timeZone),
    },
    {
      label: "Today",
      color: "text-warn",
      tasks: data.today,
      due: (t: TaskSummary) => formatZonedTime(t.dueAt ?? 0, timeZone),
    },
    {
      label: "Later this week",
      color: "text-muted-foreground",
      tasks: data.week,
      due: (t: TaskSummary) => formatDueIn(t.dueAt ?? 0, now, timeZone),
    },
  ];
  const nothingDue = data && data.overdue.length + data.today.length + data.week.length === 0;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col">
      <header className="flex items-center justify-between gap-3 px-5 pt-6 pb-3 md:px-8 md:pt-7">
        <div className="flex flex-col gap-0.5">
          {me && (
            <div className="flex items-center gap-1.5 text-sm font-semibold text-muted-foreground">
              <img src="/logo-mark.png" alt="" className="size-5 rounded-[5px]" />
              {me.team.name} team · {formatZonedWeekdayDay(openedAt, timeZone)}
            </div>
          )}
          <h1 className="text-title font-bold tracking-[-0.02em]">Due soon</h1>
        </div>
        <div className="flex items-center gap-2">
          <Link to="/search" aria-label="Search" className={headerButton}>
            <SearchIcon size={20} />
          </Link>
          <Link to="/map" aria-label="Project map" className={headerButton}>
            <ProjectsIcon size={20} />
          </Link>
          <Bell />
          <NewTaskButton />
        </div>
      </header>

      <div className="flex flex-col gap-5 px-5 pt-1 pb-[120px] md:px-8 md:pb-10">
        {me && managesTeam(me) && me.projects.length === 0 && <FirstProjectCard />}
        <SetupChecklist />
        <WrapUpCards />
        <CheckinCard streak={data?.streak} />
        <ShippedCardLink />
        {data && (
          <div className="grid grid-cols-3 gap-2.5">
            <div className={cn(STATS, "bg-danger-soft text-danger")}>
              <div className="text-stat font-bold">{data.overdue.length}</div>
              <div className="text-sm font-semibold">Overdue</div>
            </div>
            <div className={cn(STATS, "bg-warn-soft text-warn")}>
              <div className="text-stat font-bold">{data.today.length}</div>
              <div className="text-sm font-semibold">Due today</div>
            </div>
            <div className={cn(STATS, "border border-border bg-card")}>
              <div className="text-stat font-bold">{data.week.length}</div>
              <div className="text-sm font-semibold text-muted-foreground">This week</div>
            </div>
          </div>
        )}

        {home.isPending && <ListSkeleton />}
        {home.isError && (
          <ErrorNote error={home.error} fallback="Couldn't load your tasks. Reload to try again." />
        )}
        {setStatus.isError && (
          <ErrorNote error={setStatus.error} fallback="Couldn't save that. Try again." />
        )}
        {nothingDue && (
          <p className="text-base text-muted-foreground">Nothing due in the next 7 days.</p>
        )}

        {sections?.map(
          (section) =>
            section.tasks.length > 0 && (
              <section key={section.label} className="flex flex-col gap-2.5">
                <h2 className={cn("text-sm font-semibold", section.color)}>{section.label}</h2>
                {section.tasks.map((task) => (
                  <HomeTask
                    key={task.id}
                    task={task}
                    due={section.due(task)}
                    color={section.color}
                    action={homeAction(actor, task)}
                    onAction={(action) => act(task, action)}
                  />
                ))}
              </section>
            ),
        )}
        <RiskRadar />
        <CapturedList />
      </div>
      <NewTaskFab />
    </div>
  );
}
