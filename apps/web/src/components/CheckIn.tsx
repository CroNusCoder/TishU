import {
  type Checkin,
  formatIstDay,
  formatIstTime,
  queryKeys,
  startOfIstDay,
  type TodayResponse,
  todayResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { z } from "zod";
import { BackIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

export const todayQuery = {
  queryKey: queryKeys.checkinsToday,
  queryFn: () => api.get(todayResponseSchema, "/api/checkins/today"),
};

const postedResponse = z.object({ day: z.string() });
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
      api.post(postedResponse, "/api/checkins", { projectId: chosen, done, blocked, next }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.checkinsToday });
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
          maxLength={2000}
          value={done}
          onChange={(e) => setDone(e.target.value)}
          className={cn(textField, "min-h-16 resize-none py-2.5")}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Anything blocking you?</span>
        <input
          maxLength={2000}
          placeholder="Nothing"
          value={blocked}
          onChange={(e) => setBlocked(e.target.value)}
          className={cn(textField, "h-11")}
        />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className={fieldLabel}>Plan for tomorrow</span>
        <input
          maxLength={2000}
          value={next}
          onChange={(e) => setNext(e.target.value)}
          className={cn(textField, "h-11")}
        />
      </label>
      {post.isError && (
        <p role="alert" className="text-sm text-danger">
          That didn&apos;t post. Check your connection and try again.
        </p>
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

function FeedCard({ checkin }: { checkin: Checkin }) {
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
            {checkin.projectName} · {formatIstTime(checkin.createdAt)}
          </span>
        </div>
      </div>
      <div className="flex flex-col gap-1.5 text-base leading-normal break-words">
        {checkin.done && (
          <div>
            <span className="text-muted-foreground">Done:</span> {checkin.done}
          </div>
        )}
        {checkin.blocked && (
          <div className="rounded-sm bg-danger-soft px-2 py-1.5 text-danger">
            <b className="font-semibold">Blocked:</b> {checkin.blocked}
          </div>
        )}
        {checkin.next && (
          <div>
            <span className="text-muted-foreground">Tomorrow:</span> {checkin.next}
          </div>
        )}
      </div>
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
            {formatIstDay(startOfIstDay(data.day))} · {data.posted} of {data.expected} posted
          </div>
        )}
      </header>

      <div className="flex flex-col gap-[18px] px-4 pt-2 pb-6">
        {today.isPending && <ListSkeleton />}
        {today.isError && (
          <p role="alert" className="text-sm text-danger">
            Couldn&apos;t load today&apos;s check-ins. Reload to try again.
          </p>
        )}

        {/* Waits for the data, because the form starts from your own check-in. */}
        {data &&
          (mine && !editing ? (
            <section className="flex items-center gap-2.5 rounded-lg bg-ok-soft p-3.5 text-base font-semibold text-ok">
              <span className="min-w-0 flex-1">
                Posted at {formatIstTime(mine.createdAt)} · shows on {mine.projectName} in the map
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

        {data && (
          <section className="flex flex-col gap-2.5">
            <h2 className="mx-1 text-sm font-semibold text-muted-foreground">Team today</h2>
            {data.feed.map((checkin) => (
              <FeedCard key={checkin.memberId} checkin={checkin} />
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
                <span className="min-w-0 flex-1">
                  {person.name} hasn’t posted yet. Reminder goes out at 7 PM.
                </span>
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

/** "2 of 3 posted · Ananya is blocked". Names only those whose projects you can see. */
export function checkinSummary(today: TodayResponse) {
  const blocked = today.feed.filter((checkin) => checkin.blocked);
  const count = `${today.posted} of ${today.expected} posted`;
  if (blocked.length === 0) return count;
  const first = blocked[0]?.memberName.split(/\s+/)[0] ?? "";
  return blocked.length === 1
    ? `${count} · ${first} is blocked`
    : `${count} · ${blocked.length} people are blocked`;
}
