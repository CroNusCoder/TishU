import {
  formatDecisionDay,
  ApiError,
  fileBadge,
  formatDueIn,
  formatFileSize,
  formatZonedDateTime,
  highlightMatches,
  queryKeys,
  searchResponseSchema,
  type SearchResponse,
} from "@tishu/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { DecisionIcon, GuideIcon, PromptFileIcon, SearchIcon, TasksIcon } from "@/components/icons";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { useMe, useTeamTimeZone } from "@/lib/me";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

type Filter = "all" | "tasks" | "guides" | "prompts" | "checkins" | "files" | "decisions";

const WAIT_MS = 250;
const rowClass =
  "flex min-h-11 items-center gap-3 rounded-md px-2 py-2.5 text-foreground no-underline hover:bg-muted hover:text-foreground";
const iconBox = "flex size-8 flex-none items-center justify-center rounded-sm";

/** Text only: matches are split out and marked, so nothing in the results can become markup. */
function Marked({ text, tokens }: { text: string; tokens: string[] }) {
  return (
    <>
      {highlightMatches(text, tokens).map((part, index) =>
        part.match ? (
          <mark key={index} className="rounded-[2px] bg-warn-soft font-semibold text-inherit">
            {part.text}
          </mark>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  );
}

function Lines({ top, bottom }: { top: ReactNode; bottom: ReactNode }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="line-clamp-2 text-base break-words">{top}</span>
      <span className="truncate text-xs text-muted-foreground">{bottom}</span>
    </span>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-0.5">
      <h2 className="mb-1 text-sm font-semibold text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

/** Who has the most of the matching tasks, from the design's "Working on the most MCQ tasks". */
function topPeople(results: SearchResponse) {
  const counts = new Map<string, { all: number; open: number }>();
  for (const task of results.tasks) {
    if (!task.assigneeName) continue;
    const count = counts.get(task.assigneeName) ?? { all: 0, open: 0 };
    counts.set(task.assigneeName, {
      all: count.all + 1,
      open: count.open + (task.status === "done" ? 0 : 1),
    });
  }
  return [...counts].sort((a, b) => b[1].all - a[1].all).slice(0, 3);
}

export function Search({ initialQuery = "" }: { initialQuery?: string }) {
  const timeZone = useTeamTimeZone();
  const me = useMe();
  const navigate = useNavigate();
  const [typed, setTyped] = useState(initialQuery);
  const [query, setQuery] = useState(initialQuery.trim());
  const [filter, setFilter] = useState<Filter>("all");

  // Waits for a pause in typing, so one word isn't several searches.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), WAIT_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const search = useQuery({
    queryKey: queryKeys.search(query),
    enabled: query !== "",
    placeholderData: keepPreviousData,
    queryFn: () => api.get(searchResponseSchema, `/api/search?q=${encodeURIComponent(query)}`),
  });
  const results = query === "" ? undefined : search.data;
  const now = search.dataUpdatedAt;
  const tokens = results?.tokens ?? [];

  const counts: Record<Filter, number> = {
    tasks: results?.tasks.length ?? 0,
    guides: results?.guides.length ?? 0,
    prompts: results?.prompts.length ?? 0,
    checkins: (results?.checkins.length ?? 0) + (results?.comments.length ?? 0),
    files: results?.files.length ?? 0,
    decisions: results?.decisions.length ?? 0,
    all: 0,
  };
  counts.all =
    counts.tasks +
    counts.guides +
    counts.prompts +
    counts.checkins +
    counts.files +
    counts.decisions;
  const shows = (kind: Filter) => filter === "all" || filter === kind;
  const people = results ? topPeople(results) : [];
  const jump = results?.jump ?? null;

  const chips: { value: Filter; label: string }[] = [
    { value: "all", label: results ? `All · ${counts.all}` : "All" },
    { value: "tasks", label: "Tasks" },
    { value: "guides", label: "Guides" },
    { value: "prompts", label: "Prompts" },
    { value: "checkins", label: "Check-ins" },
    { value: "files", label: "Files" },
    { value: "decisions", label: "Decisions" },
  ];

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col bg-card md:border-x md:border-border">
      <h1 className="sr-only">Search</h1>
      <header className="flex items-center gap-2 border-b border-border px-4 pt-4 pb-2.5">
        <form
          role="search"
          className="flex min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            // Enter on a task key goes straight to the task, once the server has found it.
            if (jump && !search.isPlaceholderData && query === typed.trim()) {
              void navigate({ to: "/tasks/$id", params: { id: jump.id } });
            }
          }}
        >
          <label className="focus-box flex h-[46px] min-w-0 flex-1 items-center gap-2 rounded-md bg-muted px-3 text-muted-foreground">
            <SearchIcon size={18} />
            <input
              type="search"
              aria-label="Search everything"
              placeholder="Search everything"
              maxLength={100}
              enterKeyHint="go"
              autoFocus
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none"
            />
          </label>
        </form>
        <button
          type="button"
          onClick={() => void navigate({ to: "/" })}
          className="min-h-11 cursor-pointer px-1.5 text-md font-semibold text-link"
        >
          Cancel
        </button>
      </header>

      <div className="flex gap-1.5 overflow-x-auto px-4 py-2.5">
        {chips.map(({ value, label }) => {
          const on = filter === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={on}
              onClick={() => setFilter(value)}
              className={cn(
                "min-h-11 flex-none cursor-pointer rounded-sm px-3 text-sm",
                on
                  ? "bg-foreground font-semibold text-background"
                  : "border border-border bg-card font-medium text-foreground",
              )}
            >
              {label}
            </button>
          );
        })}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pt-1 pb-6">
        {search.isError && (
          <ErrorNote
            error={search.error}
            fallback="Search didn't work. Check your connection and try again."
            {...(search.error instanceof ApiError && search.error.status === 429
              ? { text: "That's a lot of searches. Wait a minute and try again." }
              : {})}
          />
        )}
        {query === "" && (
          <p className="text-base text-muted-foreground">
            Search tasks, guides, prompts, comments, check-ins, files and decisions. Type a task key
            such as KOV-42 to go straight to it.
          </p>
        )}
        {jump && (
          <Link
            to="/tasks/$id"
            params={{ id: jump.id }}
            data-testid="search-jump"
            className={cn(rowClass, "border border-border")}
          >
            <span className={cn(iconBox, "bg-foreground text-background")}>
              <TasksIcon size={16} />
            </span>
            <Lines top={`Go to ${jump.key}`} bottom={jump.title} />
          </Link>
        )}
        {results && counts.all === 0 && !jump && (
          <p className="text-base text-muted-foreground">Nothing matches that.</p>
        )}

        {results && shows("tasks") && results.tasks.length > 0 && (
          <Group title="Tasks">
            {results.tasks.map((task) => (
              <Link
                key={task.id}
                to="/tasks/$id"
                params={{ id: task.id }}
                data-testid="search-task"
                className={rowClass}
              >
                <span className={cn(iconBox, "bg-warn-soft text-warn")}>
                  <TasksIcon size={16} />
                </span>
                <Lines
                  top={<Marked text={task.title} tokens={tokens} />}
                  bottom={[
                    task.projectName,
                    task.assigneeName,
                    task.status === "done"
                      ? "Done"
                      : task.dueAt
                        ? formatDueIn(task.dueAt, now, timeZone)
                        : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                />
              </Link>
            ))}
          </Group>
        )}

        {results && shows("guides") && results.guides.length > 0 && (
          <Group title="Guides">
            {results.guides.map((guide) => (
              <Link
                key={guide.id}
                to="/guides/$id"
                params={{ id: guide.id }}
                data-testid="search-guide"
                className={rowClass}
              >
                <span className={cn(iconBox, "bg-ok-soft text-ok")}>
                  <GuideIcon size={16} />
                </span>
                <Lines
                  top={<Marked text={guide.title} tokens={tokens} />}
                  bottom={guide.projectName ?? "For the whole team"}
                />
              </Link>
            ))}
          </Group>
        )}

        {results && shows("prompts") && results.prompts.length > 0 && (
          <Group title="Prompts">
            {results.prompts.map((prompt) => (
              <Link
                key={prompt.id}
                to="/prompts/$id"
                params={{ id: prompt.id }}
                data-testid="search-prompt"
                className={rowClass}
              >
                <span className={cn(iconBox, "bg-accent text-link")}>
                  <PromptFileIcon size={16} />
                </span>
                <Lines
                  top={<Marked text={prompt.title} tokens={tokens} />}
                  bottom={[prompt.tag, `v${prompt.currentVersion}`].filter(Boolean).join(" · ")}
                />
              </Link>
            ))}
          </Group>
        )}

        {results && shows("checkins") && counts.checkins > 0 && (
          <Group title="Check-ins & comments">
            {results.checkins.map((checkin) => (
              <Link
                key={checkin.id}
                to="/checkin"
                data-testid="search-checkin"
                className={rowClass}
              >
                <Avatar name={checkin.memberName} size={32} />
                <Lines
                  top={<Marked text={checkin.text} tokens={tokens} />}
                  bottom={`${checkin.memberName}’s check-in · ${formatZonedDateTime(checkin.createdAt, timeZone)}`}
                />
              </Link>
            ))}
            {results.comments.map((comment) => (
              <Link
                key={comment.id}
                to="/tasks/$id"
                params={{ id: comment.taskId }}
                data-testid="search-comment"
                className={rowClass}
              >
                <Avatar name={comment.authorName} size={32} />
                <Lines
                  top={<Marked text={comment.body} tokens={tokens} />}
                  bottom={`${comment.authorId === me?.member.id ? "Your" : `${comment.authorName}’s`} comment on “${comment.taskTitle}”`}
                />
              </Link>
            ))}
          </Group>
        )}

        {results && shows("files") && results.files.length > 0 && (
          <Group title="Files">
            {results.files.map((file) => (
              <Link
                key={file.id}
                to="/tasks/$id"
                params={{ id: file.taskId }}
                data-testid="search-file"
                className={rowClass}
              >
                <span
                  aria-hidden="true"
                  className={cn(iconBox, "bg-danger-soft text-[9px] font-bold text-danger")}
                >
                  {fileBadge(file.filename)}
                </span>
                <Lines
                  top={<Marked text={file.filename} tokens={tokens} />}
                  bottom={`On “${file.taskTitle}” · ${formatFileSize(file.size)}`}
                />
              </Link>
            ))}
          </Group>
        )}

        {results && shows("decisions") && results.decisions.length > 0 && (
          <Group title="Decisions">
            {results.decisions.map((decision) => (
              <Link
                key={decision.id}
                to="/decisions/$id"
                params={{ id: decision.id }}
                data-testid="search-decision"
                className={rowClass}
              >
                <span className={cn(iconBox, "bg-accent text-link")}>
                  <DecisionIcon size={16} />
                </span>
                <Lines
                  top={<Marked text={decision.title} tokens={tokens} />}
                  bottom={[
                    decision.projectName ?? "For the whole team",
                    formatDecisionDay(decision.decidedOn),
                    ...(decision.superseded ? ["Replaced"] : []),
                  ].join(" · ")}
                />
              </Link>
            ))}
          </Group>
        )}

        {filter === "all" && people.length > 0 && (
          <Group title="People">
            {people.map(([name, count]) => (
              <div
                key={name}
                data-testid="search-person"
                className="flex items-center gap-3 px-2 py-2.5"
              >
                <Avatar name={name} size={32} />
                <Lines
                  top={name}
                  bottom={`${count.all} matching ${count.all === 1 ? "task" : "tasks"} · ${count.open} open`}
                />
              </div>
            ))}
          </Group>
        )}
      </div>
    </div>
  );
}
