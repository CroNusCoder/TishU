import {
  formatDecisionDay,
  formatZonedDateTime,
  queryKeys,
  type ShippedItem,
  shippedReactionResponseSchema,
  type ShippedResponse,
  shippedResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorNote } from "@/components/ErrorNote";
import { ChevronRightIcon, ShippedIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { useCan, useMe, useTeamTimeZone } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 3.05: the shipped wall. No design file: built from the tokens and the decision log's cards.

const card = "flex flex-col gap-2 rounded-lg border border-border bg-card p-4";
const muted = "text-base text-muted-foreground";
const page = "flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10";

export const shippedQuery = {
  queryKey: queryKeys.shipped,
  queryFn: () => api.get(shippedResponseSchema, "/api/shipped"),
};

function useReaction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (item: ShippedItem) =>
      item.reacted
        ? api.delete(shippedReactionResponseSchema, `/api/shipped/${item.id}/reaction`)
        : api.put(shippedReactionResponseSchema, `/api/shipped/${item.id}/reaction`),
    onSuccess: (state, item) =>
      queryClient.setQueryData<ShippedResponse>(
        queryKeys.shipped,
        (current) =>
          current && {
            ...current,
            items: current.items.map((each) =>
              each.id === item.id ? { ...each, ...state } : each,
            ),
          },
      ),
  });
}

function ShippedCard({
  item,
  onReact,
  busy,
}: {
  item: ShippedItem;
  onReact: (item: ShippedItem) => void;
  busy: boolean;
}) {
  const timeZone = useTeamTimeZone();
  const youId = useMe()?.member.id;
  const who = item.person.id === youId ? "You" : item.person.name;
  return (
    <li className={card} data-testid="shipped-item">
      <div className="flex items-start gap-3">
        <Avatar name={item.person.name} size={32} className="mt-0.5" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="text-md font-semibold break-words">
            <Link
              to="/tasks/$id"
              params={{ id: item.task.id }}
              className="inline-flex min-h-11 items-center text-foreground no-underline hover:underline"
            >
              {item.task.title}
            </Link>
          </h2>
          <p className="text-sm text-muted-foreground">
            {who} · {item.project.name} · {item.task.key}
          </p>
          {item.note && <p className="text-base break-words text-foreground">{item.note}</p>}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 pl-11">
        <span className="text-sm text-muted-foreground">
          Approved {formatZonedDateTime(item.approvedAt, timeZone)}
        </span>
        <button
          type="button"
          aria-pressed={item.reacted}
          aria-label={`Nice work${item.reactions > 0 ? ` · ${item.reactions}` : ""} on ${item.task.title}`}
          disabled={busy}
          onClick={() => onReact(item)}
          className={cn(
            "flex min-h-11 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm font-semibold disabled:cursor-default disabled:opacity-60",
            item.reacted
              ? "border-transparent bg-ok-soft text-ok"
              : "border-border bg-background text-foreground",
          )}
        >
          Nice work
          {item.reactions > 0 && <span aria-hidden="true">· {item.reactions}</span>}
        </button>
      </div>
    </li>
  );
}

/** `/shipped`: work approved this team week, newest first. */
export function ShippedScreen() {
  const shipped = useQuery(shippedQuery);
  const reaction = useReaction();
  const data = shipped.data;

  return (
    <div className={page}>
      <h1 className="text-title font-bold tracking-[-0.02em]">Shipped this week</h1>
      <p className={cn(muted, "max-w-3xl")}>
        {data
          ? `Work approved since Monday, ${formatDecisionDay(data.weekStart)}, newest first.`
          : "Work approved this week, newest first."}
      </p>
      {shipped.isPending && <ListSkeleton className="max-w-3xl" />}
      {shipped.isError && (
        <ErrorNote
          error={shipped.error}
          fallback="We couldn't load the wall. Reload to try again."
        />
      )}
      {reaction.isError && (
        <ErrorNote error={reaction.error} fallback="Couldn't save that. Try again." />
      )}
      {data && data.items.length === 0 && (
        <p className={cn(muted, "max-w-3xl")} data-testid="shipped-empty">
          Nothing approved yet this week. Work shows up here once its reviewer approves it.
        </p>
      )}
      {data && data.items.length > 0 && (
        <ul className="flex max-w-3xl flex-col gap-3">
          {data.items.map((item) => (
            <ShippedCard
              key={item.id}
              item={item}
              onReact={(each) => reaction.mutate(each)}
              busy={reaction.isPending && reaction.variables?.id === item.id}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Home's way in: how much was approved this week. */
export function ShippedCardLink() {
  const sees = useCan("see_shipped");
  const count = useQuery({ ...shippedQuery, enabled: sees }).data?.items.length;
  if (!sees) return null;
  return (
    <Link
      to="/shipped"
      className="flex min-h-11 items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-3 text-foreground no-underline hover:text-foreground"
    >
      <span className="flex size-9 flex-none items-center justify-center rounded-md bg-accent text-link">
        <ShippedIcon size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="text-base font-semibold">Shipped this week</span>
        <span className="text-sm text-muted-foreground">
          {count === undefined
            ? " "
            : count === 0
              ? "Nothing approved yet"
              : `${count} ${count === 1 ? "piece" : "pieces"} of work approved`}
        </span>
      </span>
      <span className="flex-none text-muted-foreground">
        <ChevronRightIcon size={16} />
      </span>
    </Link>
  );
}
