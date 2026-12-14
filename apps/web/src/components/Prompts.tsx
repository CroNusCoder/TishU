import {
  formatTimeAgo,
  listPromptsResponseSchema,
  type PromptSummary,
  queryKeys,
} from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { CopyIcon, PlusIcon, SearchIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { aboveStretch, stretchedLink } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { useCan, useMe } from "@/lib/me";
import { firstTimeLabel, type PromptSort, sortPrompts } from "@/lib/prompt-results";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

export const promptsQuery = {
  queryKey: queryKeys.prompts,
  queryFn: () => api.get(listPromptsResponseSchema, "/api/prompts"),
};

/** Copies text and shows "Copied" for a moment. */
export function useCopy() {
  const [copied, setCopied] = useState(false);
  const copy = (text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  return { copied, copy };
}

function PromptCard({
  prompt,
  youId,
  now,
}: {
  prompt: PromptSummary;
  youId?: string;
  now: number;
}) {
  const { copied, copy } = useCopy();
  const who = prompt.authorId === youId ? "You" : prompt.authorName;
  return (
    <article
      data-testid="prompt-card"
      data-card
      className="relative flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex items-start justify-between gap-2.5">
        <Link
          to="/prompts/$id"
          params={{ id: prompt.id }}
          data-stretched
          className={cn(stretchedLink, "text-[16px] leading-[1.3] font-semibold no-underline")}
        >
          {prompt.title}
        </Link>
        {prompt.tag && (
          <span className="flex-none rounded-xs bg-accent px-2 py-[3px] text-xs font-semibold text-link">
            {prompt.tag}
          </span>
        )}
      </div>
      <div className="rounded-md bg-background p-2.5 font-mono text-[12.5px] leading-[1.55] text-secondary-foreground">
        <div className="line-clamp-2">{prompt.body}</div>
      </div>
      <div className="flex items-center justify-between gap-2.5">
        <div className="text-xs text-muted-foreground">
          v{prompt.currentVersion} · {who} · {formatTimeAgo(prompt.updatedAt, now)}
          {prompt.firstTimeRate !== null && <> · {firstTimeLabel(prompt.firstTimeRate)}</>}
        </div>
        <button
          type="button"
          aria-label={`Copy ${prompt.title}`}
          onClick={() => copy(prompt.body)}
          className={cn(
            aboveStretch,
            "flex min-h-11 flex-none cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 text-sm font-semibold text-foreground",
          )}
        >
          <CopyIcon size={15} />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </article>
  );
}

export function Prompts() {
  const me = useMe();
  const canEditPrompts = useCan("edit_prompts");
  const list = useQuery(promptsQuery);
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [sort, setSort] = useState<PromptSort>("title");

  const prompts = list.data?.prompts ?? [];
  const tags = [...new Set(prompts.flatMap((p) => (p.tag ? [p.tag] : [])))].sort();
  const words = search.trim().toLowerCase();
  const shown = sortPrompts(
    prompts.filter(
      (p) =>
        (tag === null || p.tag === tag) &&
        (!words || p.title.toLowerCase().includes(words) || p.body.toLowerCase().includes(words)),
    ),
    sort,
  );

  const chip = (selected: boolean) =>
    cn(
      "min-h-11 flex-none cursor-pointer rounded-sm px-3.5 text-sm",
      selected
        ? "bg-foreground font-semibold text-background"
        : "border border-border bg-card font-medium text-foreground",
    );

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col">
      <header className="flex flex-col gap-3.5 px-5 pt-6 pb-3 md:px-8 md:pt-7">
        <div className="flex items-center justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            {me && list.data && (
              <div className="text-sm font-semibold text-muted-foreground">
                {me.team.name} team · {prompts.length} {prompts.length === 1 ? "prompt" : "prompts"}
              </div>
            )}
            <h1 className="text-title font-bold tracking-[-0.02em]">Prompts</h1>
          </div>
          {canEditPrompts && (
            <Link
              to="/prompts/new"
              className="flex h-11 items-center gap-1.5 rounded-sm bg-button hover:bg-button-hover px-4 text-base font-semibold text-button-foreground no-underline hover:text-button-foreground"
            >
              <PlusIcon size={16} />
              New
            </Link>
          )}
        </div>
        <label className="focus-box flex h-[46px] items-center gap-2.5 rounded-md border border-border bg-card px-3.5 text-muted-foreground">
          <SearchIcon size={18} />
          <span className="sr-only">Search prompts</span>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search prompts"
            className="min-w-0 flex-1 bg-transparent text-md text-foreground outline-none"
          />
        </label>
        {tags.length > 0 && (
          <div className="flex gap-2 overflow-x-auto">
            <button
              type="button"
              aria-pressed={tag === null}
              onClick={() => setTag(null)}
              className={chip(tag === null)}
            >
              All
            </button>
            {tags.map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={tag === name}
                onClick={() => setTag(tag === name ? null : name)}
                className={chip(tag === name)}
              >
                {name}
              </button>
            ))}
          </div>
        )}
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          Sort by
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value === "firstTime" ? "firstTime" : "title")}
            className="h-11 rounded-md border border-border bg-card px-3 text-sm text-foreground"
          >
            <option value="title">Title</option>
            <option value="firstTime">First-time approval</option>
          </select>
        </label>
      </header>
      <div className="flex flex-col gap-3 px-5 pt-1 pb-6 md:px-8 md:pb-10">
        {list.isError && (
          <ErrorNote error={list.error} fallback="Couldn't load prompts. Reload to try again." />
        )}
        {list.isPending && <ListSkeleton />}
        {list.data && prompts.length === 0 && (
          <p className="text-base text-muted-foreground">
            No prompts yet.{canEditPrompts ? " Add one you use often." : ""}
          </p>
        )}
        {list.data && prompts.length > 0 && shown.length === 0 && (
          <p className="text-base text-muted-foreground">No prompts match that.</p>
        )}
        {shown.map((prompt) => (
          <PromptCard
            key={prompt.id}
            prompt={prompt}
            youId={me?.member.id}
            now={list.dataUpdatedAt}
          />
        ))}
      </div>
    </div>
  );
}
