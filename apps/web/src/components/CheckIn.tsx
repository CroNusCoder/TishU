import {
  type Checkin,
  CHECKIN_TEXT_MAX,
  formatZonedTime,
  formatZonedWeekdayDay,
  postCheckinResponseSchema,
  queryKeys,
  resolveCheckinResponseSchema,
  zonedDaySpan,
  ApiError,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { BackIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { blockedState, todayQuery } from "@/lib/checkins";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const textField = "rounded-md border border-border bg-background px-3 text-md text-foreground";

function CheckinForm({ mine, onPosted }: { mine: Checkin | null; onPosted: () => void }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const projects = me?.projects ?? [];
  const [projectId, setProjectId] = useState(mine?.projectId ?? "");
  const chosen = projectId || projects[0]?.id || "";
  const [done, setDone] = useState(mine?.done ?? "");
  const [blocked, setBlocked] = useState(mine?.blocked ?? "");
  const [next, setNext] = useState(mine?.next ?? "");

  const post = useMutation({
    mutationFn: () =>
      api.post(postCheckinResponseSchema, "/api/checkins", {
        projectId: chosen,
        done,
        blocked,
        next,
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.checkinsToday });
      // Home shows your streak (step 3.05), which today's check-in may have just extended.
      void queryClient.invalidateQueries({ queryKey: queryKeys.home });
      onPosted();
    },
  });
  const empty = !done.trim() && !blocked.trim() && !next.trim();

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (chosen && !empty) post.mutate();
      }}
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      <h2 className="text-md font-semibold">Your update</h2>
      <div role="group" aria-label="Project" className="flex flex-wrap gap-1.5">
        {projects.map((project) => {
          const on = chosen === project.id;
          return (
            <button
              key={project.id}
              type="button"
              aria-pressed={on}
              onClick={() => setProjectId(project.id)}
              className={cn(
                "min-h-11 cursor-pointer rounded-sm border px-2.5 text-sm font-semibold",
                on
                  ? "border-primary bg-accent text-link"
                  : "border-border bg-card text-secondary-foreground",
              )}
            >
              {project.name}
            </button>
          );
        })}
      </div>
      {projects.length === 0 && (
        <p className="text-sm text-muted-foreground">
          You aren&apos;t on any projects yet. Ask an admin to add you.
        </p>
      )}
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>What did you get done?</span>
        <textarea
          maxLength={CHECKIN_TEXT_MAX}
          value={done}
          onChange={(e) => setDone(e.target.value)}
          className={cn(textField, "min-h-16 resize-none py-2.5")}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Anything blocking you?</span>
        <input
          maxLength={CHECKIN_TEXT_MAX}
          placeholder="Nothing"
          value={blocked}
          onChange={(e) => setBlocked(e.target.value)}
          className={cn(textField, "h-11")}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Plan for tomorrow</span>
        <input
          maxLength={CHECKIN_TEXT_MAX}
          value={next}
          onChange={(e) => setNext(e.target.value)}
          className={cn(textField, "h-11")}
        />
      </label>
      {post.isError && (
        <ErrorNote
          error={post.error}
          fallback="That didn't post. Check your connection and try again."
        />
      )}
      <button
        type="submit"
        disabled={post.isPending || empty || !chosen}
        className="min-h-[46px] cursor-pointer rounded-md bg-button hover:bg-button-hover text-md font-semibold text-button-foreground disabled:opacity-50"
      >
        {mine ? "Save changes" : "Post check-in"}
      </button>
    </form>
  );
}

function ResolveButton({ checkin }: { checkin: Checkin }) {
  const queryClient = useQueryClient();
  const resolve = useMutation({
    mutationFn: () =>
      api.post(resolveCheckinResponseSchema, `/api/checkins/${checkin.id}/resolve`, {}),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.checkinsToday }),
  });
  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={resolve.isPending}
        onClick={() => resolve.mutate()}
        aria-label={`Mark resolved: ${checkin.memberName}`}
        className="min-h-11 cursor-pointer self-start rounded-md border border-border bg-card px-3.5 text-sm font-semibold text-foreground disabled:opacity-50"
      >
        Mark resolved
      </button>
      {resolve.isError && (
        <p role="alert" className="text-sm text-danger">
          {resolve.error instanceof ApiError && resolve.error.detail
            ? resolve.error.detail
            : "That didn\u2019t save. Check your connection and try again."}
        </p>
      )}
    </div>
  );
}

function FeedCard({
  checkin,
  timeZone,
  showDay = false,
  resolvable = true,
}: {
  checkin: Checkin;
  timeZone: string;
  showDay?: boolean;
  /** The feed leaves the button to the Blocked list above it, so it shows once. */
  resolvable?: boolean;
}) {
  const state = blockedState(checkin);
  const when = showDay
    ? `${formatZonedWeekdayDay(checkin.createdAt, timeZone)}, ${formatZonedTime(checkin.createdAt, timeZone)}`
    : formatZonedTime(checkin.createdAt, timeZone);
  return (
    <article
      data-testid="checkin"
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex items-center gap-2.5">
        <Avatar name={checkin.memberName} size={30} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-base font-semibold">{checkin.memberName}</span>
          <span className="text-xs text-muted-foreground">
            {checkin.projectName} · {when}
            {checkin.updatedAt !== null && " · edited"}
          </span>
        </div>
      </div>
      {/* Plain text, as typed: nothing here becomes HTML. */}
      <div className="flex flex-col gap-1.5 text-base leading-normal break-words whitespace-pre-line">
        {checkin.done && (
          <div>
            <span className="text-muted-foreground">Done:</span> {checkin.done}
          </div>
        )}
        {checkin.blocked && (
          <div
            data-testid="checkin-blocked"
            className={cn(
              "rounded-sm px-2 py-1.5",
              state.tone === "blocked"
                ? "bg-danger-soft text-danger"
                : "bg-muted text-secondary-foreground",
            )}
          >
            <b className="font-semibold">Blocked:</b> {checkin.blocked}
            {state.note && (
              <span className="mt-1 block text-sm text-muted-foreground">{state.note}</span>
            )}
          </div>
        )}
        {checkin.next && (
          <div>
            <span className="text-muted-foreground">Tomorrow:</span> {checkin.next}
          </div>
        )}
      </div>
      {resolvable && checkin.canResolve && <ResolveButton checkin={checkin} />}
    </article>
  );
}

export function CheckIn() {
  const today = useQuery(todayQuery);
  const [editing, setEditing] = useState(false);
  const data = today.data;
  const mine = data?.mine ?? null;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col">
      <header className="flex flex-col gap-1 px-5 pt-3 pb-2">
        <Link
          to="/"
          className="-ml-2 flex min-h-11 items-center gap-1 self-start px-2 text-md font-semibold no-underline"
        >
          <BackIcon size={20} />
          Home
        </Link>
        <h1 className="text-stat font-bold tracking-[-0.02em]">Daily check-in</h1>
        {data && (
          <div className="text-base text-muted-foreground">
            {formatZonedWeekdayDay(zonedDaySpan(data.day, data.timeZone).start, data.timeZone)} ·{" "}
            {data.posted} of {data.expected} posted
          </div>
        )}
      </header>

      <div className="flex flex-col gap-[18px] px-4 pt-2 pb-6">
        {today.isPending && <ListSkeleton />}
        {today.isError && (
          <ErrorNote
            error={today.error}
            fallback="Couldn't load today's check-ins. Reload to try again."
          />
        )}

        {/* Waits for the data, because the form starts from your own check-in. */}
        {data &&
          (mine && !editing ? (
            <section className="flex items-center gap-2.5 rounded-lg bg-ok-soft p-3.5 text-base font-semibold text-ok">
              <span className="min-w-0 flex-1">
                Posted at {formatZonedTime(mine.createdAt, data.timeZone)} · shows on{" "}
                {mine.projectName} in the map
              </span>
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="min-h-11 flex-none cursor-pointer rounded-md px-2 text-sm font-semibold underline"
              >
                Edit
              </button>
            </section>
          ) : (
            <CheckinForm mine={mine} onPosted={() => setEditing(false)} />
          ))}

        {data && data.flagged.length > 0 && (
          <section aria-labelledby="flagged-title" className="flex flex-col gap-2.5">
            <h2 id="flagged-title" className="mx-1 text-sm font-semibold text-danger">
              Blocked, waiting for you
            </h2>
            {data.flagged.map((checkin) => (
              <FeedCard
                key={checkin.id}
                checkin={checkin}
                timeZone={data.timeZone}
                showDay={checkin.day !== data.day}
              />
            ))}
          </section>
        )}

        {data && (
          <section aria-labelledby="team-today" className="flex flex-col gap-2.5">
            <h2 id="team-today" className="mx-1 text-sm font-semibold text-muted-foreground">
              Team today
            </h2>
            {data.feed.map((checkin) => (
              <FeedCard
                key={checkin.id}
                checkin={checkin}
                timeZone={data.timeZone}
                resolvable={false}
              />
            ))}
            {data.missing.map((person) => (
              <div
                key={person.id}
                data-testid="not-posted"
                className="flex items-center gap-2.5 rounded-lg border border-dashed border-control px-3.5 py-3 text-base text-muted-foreground"
              >
                <Avatar
                  name={person.name}
                  size={30}
                  className="bg-muted text-secondary-foreground"
                />
                <span className="min-w-0 flex-1">{person.name} hasn’t posted yet.</span>
              </div>
            ))}
            {data.feed.length === 0 && data.missing.length === 0 && (
              <p className="mx-1 text-base text-muted-foreground">Nothing posted yet today.</p>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
