import { SETUP_ITEM_LABELS, type SetupItem } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ErrorNote } from "@/components/ErrorNote";
import { useCan } from "@/lib/me";
import { setupChecklistQuery, useDismissChecklist } from "@/lib/teams";
import { cn } from "@/lib/utils";

/** Where each item is done in the web app. */
const ROUTES: Record<SetupItem, "/admin" | "/map" | "/guides/new" | "/tasks/new"> = {
  invite: "/admin",
  tree: "/map",
  guide: "/guides/new",
  assign: "/tasks/new",
};

/**
 * Step 5.01: a new team's first four things, on Home for owners and admins. Each ticks itself from what the team
 * has done, the sample left out. It goes when they're all done or someone hides it.
 */
export function SetupChecklist() {
  const allowed = useCan("see_setup_checklist");
  const checklist = useQuery({ ...setupChecklistQuery, enabled: allowed });
  const dismiss = useDismissChecklist();
  const items = checklist.data?.checklist?.items;
  if (!allowed || !items || items.every((item) => item.done)) return null;
  const done = items.filter((item) => item.done).length;

  return (
    <section
      aria-labelledby="setup-heading"
      data-testid="setup-checklist"
      className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h2 id="setup-heading" className="text-base font-semibold">
            Set up your team
          </h2>
          <div className="text-sm text-muted-foreground">
            {done} of {items.length} done
          </div>
        </div>
        <button
          type="button"
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate()}
          className="min-h-11 flex-none cursor-pointer rounded-lg px-2 text-sm font-semibold text-muted-foreground disabled:opacity-60"
        >
          Hide
        </button>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className="h-full bg-link" style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      <ul className="flex flex-col">
        {items.map((item) => (
          <li
            key={item.key}
            className="[&:not(:first-child)]:border-t [&:not(:first-child)]:border-muted"
          >
            <Link
              to={ROUTES[item.key]}
              className="flex min-h-11 items-center gap-3 py-1 text-foreground no-underline hover:text-foreground"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-6 flex-none items-center justify-center rounded-full border text-xs font-bold",
                  item.done ? "border-transparent bg-ok-soft text-ok" : "border-border",
                )}
              >
                {item.done ? "✓" : ""}
              </span>
              <span className={cn("text-md", item.done && "text-muted-foreground line-through")}>
                {SETUP_ITEM_LABELS[item.key]}
              </span>
              <span className="sr-only">{item.done ? ", done" : ", to do"}</span>
            </Link>
          </li>
        ))}
      </ul>
      {dismiss.isError && (
        <ErrorNote error={dismiss.error} fallback="Couldn't hide it. Try again." />
      )}
    </section>
  );
}
