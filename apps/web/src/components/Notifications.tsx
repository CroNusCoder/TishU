import {
  addIstDays,
  formatIstTime,
  formatIstWeekdayDay,
  istDay,
  listNotificationsResponseSchema,
  type NotificationFilter,
  type NotificationItem,
  type NotificationKind,
  okResponseSchema,
  queryKeys,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { BackIcon, BellIcon } from "@/components/icons";
import { PushOnLine } from "@/components/PushCard";
import { ListSkeleton } from "@/components/Skeleton";
import { unreadQuery } from "@/lib/notifications";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";

const DUE = { glyph: "!", tone: "bg-danger-soft text-danger" };
const SOON = { glyph: "◷", tone: "bg-warn-soft text-warn" };
const UPDATE = { glyph: "✓", tone: "bg-ok-soft text-ok" };
const COMMENT = { glyph: "”", tone: "bg-accent text-link" };
const PEOPLE = { glyph: "+", tone: "bg-accent text-link" };
const SUMMARY = { glyph: "☰", tone: "bg-muted text-secondary-foreground" };

const ICONS: Record<NotificationKind, { glyph: string; tone: string }> = {
  assigned: UPDATE,
  mention: COMMENT,
  comment: COMMENT,
  started: UPDATE,
  done: UPDATE,
  submitted: UPDATE,
  reviewed: UPDATE,
  blocked: DUE,
  joined: PEOPLE,
  due_soon: SOON,
  missed: DUE,
  code_unused: SOON,
  nudge: SUMMARY,
  summary: SUMMARY,
};

const FILTERS: { value: NotificationFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "deadlines", label: "Deadlines" },
  { value: "updates", label: "Updates" },
];

function timeLabel(item: NotificationItem, now: number) {
  const day = istDay(item.createdAt);
  const today = istDay(now);
  const when =
    day === today
      ? formatIstTime(item.createdAt)
      : day === addIstDays(today, -1)
        ? `${formatIstWeekdayDay(item.createdAt).split(" ")[0]} ${formatIstTime(item.createdAt)}`
        : formatIstWeekdayDay(item.createdAt);
  return item.kind === "summary" ? `${when} · daily summary` : when;
}

function Row({
  item,
  first,
  now,
  onOpen,
}: {
  item: NotificationItem;
  first: boolean;
  now: number;
  onOpen: () => void;
}) {
  const router = useRouter();
  const unread = item.readAt === null;
  const icon = ICONS[item.kind];
  const content = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "flex size-9 flex-none items-center justify-center rounded-lg text-md font-bold",
          icon.tone,
        )}
      >
        {icon.glyph}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <span className="text-base leading-[1.4] break-words text-foreground">
          <b className="font-semibold">{item.title}</b> {item.body}
        </span>
        <span className="text-xs text-muted-foreground">{timeLabel(item, now)}</span>
      </span>
      {unread && (
        <span
          role="img"
          aria-label="Unread"
          className="mt-1.5 size-2.5 flex-none rounded-[5px] bg-primary"
        />
      )}
    </>
  );
  const className = cn(
    "flex items-start gap-3 px-3.5 py-3 text-left no-underline",
    !first && "border-t border-muted",
    unread ? "bg-accent/30" : "bg-card",
  );

  // Links are written by the server, and only ever point inside the app.
  if (item.link?.startsWith("/")) {
    const link = item.link;
    return (
      <a
        href={link}
        data-testid="notification"
        className={className}
        onClick={(event) => {
          event.preventDefault();
          onOpen();
          router.history.push(link);
        }}
      >
        {content}
      </a>
    );
  }
  return (
    <button
      type="button"
      data-testid="notification"
      onClick={onOpen}
      className={cn(className, "w-full cursor-pointer")}
    >
      {content}
    </button>
  );
}

export function Notifications() {
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<NotificationFilter>("all");
  const list = useQuery({
    queryKey: queryKeys.notifications(filter),
    queryFn: () => api.get(listNotificationsResponseSchema, `/api/notifications?filter=${filter}`),
  });

  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.allNotifications }),
      queryClient.invalidateQueries({ queryKey: unreadQuery.queryKey }),
    ]);
  const markRead = useMutation({
    mutationFn: (id: string) => api.post(okResponseSchema, `/api/notifications/${id}/read`),
    onSettled: refresh,
  });
  const markAll = useMutation({
    mutationFn: () => api.post(okResponseSchema, "/api/notifications/read-all"),
    onSettled: refresh,
  });

  const unread = list.data?.unread ?? 0;
  const empty = list.data?.groups.length === 0;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col">
      <header className="flex flex-col gap-2 px-5 pt-3 pb-2.5">
        <div className="flex items-center justify-between">
          <Link
            to="/"
            className="-ml-2 flex min-h-11 items-center gap-1 px-2 text-md font-semibold no-underline"
          >
            <BackIcon size={20} />
            Home
          </Link>
          <button
            type="button"
            disabled={unread === 0}
            onClick={() => markAll.mutate()}
            className="min-h-11 cursor-pointer px-1 text-base font-semibold text-link disabled:cursor-default disabled:text-muted-foreground"
          >
            Mark all read
          </button>
        </div>
        <h1 className="text-title font-bold tracking-[-0.02em]">Notifications</h1>
        <PushOnLine />
        <div className="mt-1 flex flex-wrap gap-2">
          {FILTERS.map(({ value, label }) => {
            const on = filter === value;
            return (
              <button
                key={value}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(value)}
                className={cn(
                  "min-h-11 cursor-pointer rounded-sm border px-3.5 text-sm font-semibold",
                  on
                    ? "border-foreground bg-foreground text-background"
                    : "border-border bg-card text-foreground",
                )}
              >
                {value === "all" && unread > 0 ? `All · ${unread} new` : label}
              </button>
            );
          })}
        </div>
      </header>

      <div className="flex flex-col gap-3.5 px-4 pt-1 pb-6">
        {list.isPending && <ListSkeleton />}
        {list.isError && (
          <p role="alert" className="px-1 text-sm text-danger">
            Couldn&apos;t load your notifications. Reload to try again.
          </p>
        )}
        {(markRead.isError || markAll.isError) && (
          <p role="alert" className="px-1 text-sm text-danger">
            Couldn&apos;t save that. Try again.
          </p>
        )}
        {empty && (
          <div className="flex flex-col items-center gap-2 py-10 text-center text-muted-foreground">
            <BellIcon size={28} />
            <p className="text-base">
              {filter === "all" ? "Nothing yet." : "Nothing here yet."} Assignments, mentions and
              deadlines show up here.
            </p>
          </div>
        )}
        {list.data?.groups.map((group) => (
          <section key={group.label} className="flex flex-col gap-2">
            <h2 className="mx-1 text-sm font-semibold text-muted-foreground">{group.label}</h2>
            <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-card">
              {group.items.map((item, index) => (
                <Row
                  key={item.id}
                  item={item}
                  first={index === 0}
                  now={list.dataUpdatedAt}
                  onOpen={() => {
                    if (item.readAt === null) markRead.mutate(item.id);
                  }}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
