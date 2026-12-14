import { formatTimeAgo } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { BackIcon, ChevronRightIcon, PlusIcon, SearchIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { stretchedLink } from "@/components/TaskBits";
import { groupGuides, guidesQuery } from "@/lib/guides";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

/** Library › Guides. No design for this: it follows Prompts.dc.html's list, grouped by project. */
export function Guides() {
  const me = useMe();
  const list = useQuery(guidesQuery);
  const [search, setSearch] = useState("");

  const guides = list.data?.guides ?? [];
  const groups = groupGuides(guides, search);
  const canCreate =
    list.data !== undefined &&
    (list.data.canCreate.team || list.data.canCreate.projectIds.length > 0);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col">
      <header className="flex flex-col gap-3.5 px-5 pt-4 pb-3 md:px-8 md:pt-5">
        <Link
          to="/library"
          className="-ml-2 flex min-h-11 items-center gap-1 self-start px-2 text-md font-semibold no-underline"
        >
          <BackIcon size={20} />
          Library
        </Link>
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            {me && list.data && (
              <div className="text-sm font-semibold text-muted-foreground">
                {me.team.name} team · {guides.length} {guides.length === 1 ? "guide" : "guides"}
              </div>
            )}
            <h1 className="text-title font-bold tracking-[-0.02em]">Guides</h1>
          </div>
          {canCreate && (
            <Link
              to="/guides/new"
              search={{}}
              className="flex h-11 items-center gap-1.5 rounded-sm bg-button px-4 text-base font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground"
            >
              <PlusIcon size={16} />
              New
            </Link>
          )}
        </div>
        <label className="focus-box flex h-[46px] items-center gap-2.5 rounded-md border border-border bg-card px-3.5 text-muted-foreground">
          <SearchIcon size={18} />
          <span className="sr-only">Search guides by title</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by title"
            className="min-w-0 flex-1 bg-transparent text-md text-foreground outline-none"
          />
        </label>
      </header>
      <div className="flex flex-col gap-5 px-5 pt-1 pb-6 md:px-8 md:pb-10">
        {list.isError && (
          <ErrorNote error={list.error} fallback="Couldn't load guides. Reload to try again." />
        )}
        {list.isPending && <ListSkeleton />}
        {list.data && guides.length === 0 && (
          <p className="text-base text-muted-foreground">
            No guides yet.
            {canCreate ? " Write down how a piece of work is done, once, for everyone." : ""}
          </p>
        )}
        {list.data && guides.length > 0 && groups.length === 0 && (
          <p className="text-base text-muted-foreground">No guide titles match that.</p>
        )}
        {groups.map((group) => (
          <section
            key={group.key}
            aria-labelledby={`guides-${group.key}`}
            className="flex flex-col gap-2"
          >
            <h2 id={`guides-${group.key}`} className="text-sm font-semibold text-muted-foreground">
              {group.name}
            </h2>
            <ul className="flex flex-col rounded-lg border border-border bg-card">
              {group.guides.map((guide, index) => (
                <li
                  key={guide.id}
                  data-testid="guide-row"
                  data-card
                  className={cn(
                    "relative flex items-center gap-3 px-3.5 py-3",
                    index > 0 && "border-t border-muted",
                  )}
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <Link
                      to="/guides/$id"
                      params={{ id: guide.id }}
                      data-stretched
                      className={cn(
                        stretchedLink,
                        "text-md leading-[1.3] font-semibold text-foreground no-underline",
                      )}
                    >
                      {guide.title}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      v{guide.version} · {guide.updatedByName} ·{" "}
                      {formatTimeAgo(guide.updatedAt, list.dataUpdatedAt)}
                    </span>
                  </span>
                  <span className="text-muted-foreground">
                    <ChevronRightIcon size={18} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
