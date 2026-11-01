import {
  ApiError,
  fileBadge,
  formatDue,
  formatFileSize,
  formatIstDateTime,
  highlightMatches,
  queryKeys,
  searchResponseSchema,
  type SearchResponse,
} from "@tishu/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { PromptFileIcon, SearchIcon, TasksIcon } from "@/components/icons";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

type Filter = "all" | "tasks" | "prompts" | "checkins" | "files";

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

export function Search() {
  const me = useMe();
  const navigate = useNavigate();
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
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
    prompts: results?.prompts.length ?? 0,
    checkins: (results?.checkins.length ?? 0) + (results?.comments.length ?? 0),
    files: results?.files.length ?? 0,
    all: 0,
  };
  counts.all = counts.tasks + counts.prompts + counts.checkins + counts.files;
  const shows = (kind: Filter) => filter === "all" || filter === kind;
  const people = results ? topPeople(results) : [];

  const chips: { value: Filter; label: string }[] = [
    { value: "all", label: results ? `All · ${counts.all}` : "All" },
    { value: "tasks", label: "Tasks" },
    { value: "prompts", label: "Prompts" },
    { value: "checkins", label: "Check-ins" },
    { value: "files", label: "Files" },
  ];

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col bg-card md:border-x md:border-border">
      <h1 className="sr-only">Search</h1>
      <header className="flex items-center gap-2 border-b border-border px-4 pt-4 pb-2.5">
        <label className="focus-box flex h-[46px] min-w-0 flex-1 items-center gap-2 rounded-md bg-muted px-3 text-muted-foreground">
          <SearchIcon size={18} />
          <input
            type="search"
            aria-label="Search everything"
            placeholder="Search everything"
            maxLength={100}

            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="min-w-0 flex-1 bg-transparent text-[16px] text-foreground outline-none"
          />
        </label>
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
          <p role="alert" className="text-sm text-danger">
            {search.error instanceof ApiError && search.error.status === 429
              ? "That's a lot of searches. Wait a minute and try again."
              : "Search didn't work. Check your connection and try again."}
          </p>
        )}
        {query === "" && (
          <p className="text-base text-muted-foreground">
            Search tasks, prompts, comments, check-ins and files.
          </p>
        )}
        {results && counts.all === 0 && (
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
                        ? formatDue(task.dueAt, now)
                        : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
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
                  bottom={`${checkin.memberName}’s check-in · ${formatIstDateTime(checkin.createdAt)}`}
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
