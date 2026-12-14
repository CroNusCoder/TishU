import {
  formatZonedDateTime,
  formatTimeAgo,
  okResponseSchema,
  promptDetailSchema,
  promptVariables,
  promptVersionResponseSchema,
  queryKeys,
  splitPrompt,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { BackIcon, PencilIcon, TasksIcon } from "@/components/icons";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { canCreateAnyTask, useCan, useMe, useTeamTimeZone } from "@/lib/me";
import { resultsLine } from "@/lib/prompt-results";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";
import { ViaClaude } from "./Via";

export const promptQuery = (id: string) => ({
  queryKey: queryKeys.prompt(id),
  queryFn: () => api.get(promptDetailSchema, `/api/prompts/${id}`),
});

export function invalidatePrompts(queryClient: ReturnType<typeof useQueryClient>, id?: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.prompts }),
    ...(id ? [queryClient.invalidateQueries({ queryKey: queryKeys.prompt(id) })] : []),
  ]);
}

const twoButtons =
  "flex h-[50px] items-center justify-center gap-2 rounded-md text-md font-semibold no-underline";

export function PromptDetail({ id }: { id: string }) {
  const timeZone = useTeamTimeZone();
  const me = useMe();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const query = useQuery(promptQuery(id));
  const prompt = query.data;
  const canEdit = useCan("edit_prompts");

  const restore = useMutation({
    mutationFn: (version: number) =>
      api.post(promptVersionResponseSchema, `/api/prompts/${id}/restore`, { version }),
    onSettled: () => invalidatePrompts(queryClient, id),
  });
  const archive = useMutation({
    mutationFn: () => api.post(okResponseSchema, `/api/prompts/${id}/archive`),
    onSuccess: async () => {
      await invalidatePrompts(queryClient);
      queryClient.removeQueries({ queryKey: queryKeys.prompt(id) });
      await navigate({ to: "/prompts" });
    },
  });

  const whoName = (authorId: string, name: string) => (authorId === me?.member.id ? "You" : name);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col">
      <header className="flex items-center justify-between px-3 pt-4 pb-2">
        <Link
          to="/prompts"
          className="flex min-h-11 items-center gap-1 px-2 text-md font-semibold no-underline"
        >
          <BackIcon size={20} />
          Prompts
        </Link>
        {prompt && canEdit && (
          <Link
            to="/prompts/$id/edit"
            params={{ id }}
            className="flex min-h-11 items-center px-3.5 text-md font-semibold text-foreground no-underline hover:text-foreground"
          >
            Edit
          </Link>
        )}
      </header>

      {query.isPending && <ListSkeleton className="px-5 pt-2" rows={3} />}
      {query.isError && (
        <ErrorNote
          error={query.error}
          fallback="We couldn't find that prompt. It may have been archived."
          className="px-5 text-base"
        />
      )}

      {prompt && (
        <div className="flex flex-col gap-4 px-5 pb-6">
          <div className="flex flex-col gap-2">
            <h1 className="text-stat font-bold tracking-[-0.02em]">{prompt.title}</h1>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              {prompt.tag && (
                <span className="rounded-xs bg-accent px-2 py-[3px] text-xs font-semibold text-link">
                  {prompt.tag}
                </span>
              )}
              <span>
                v{prompt.currentVersion} · edited by {whoName(prompt.authorId, prompt.authorName)},{" "}
                {formatTimeAgo(prompt.updatedAt, query.dataUpdatedAt)}
              </span>
              <span>
                · used in {prompt.usedInTasks} {prompt.usedInTasks === 1 ? "task" : "tasks"}
              </span>
            </div>
          </div>

          <div
            data-testid="prompt-body"
            className="rounded-lg border border-border bg-card p-4 font-mono text-sm leading-[1.6] break-words whitespace-pre-wrap"
          >
            {splitPrompt(prompt.body).map((segment, index) =>
              segment.variable ? (
                <span key={index} className="rounded-xs bg-warn-soft px-[3px] text-warn">
                  {segment.text}
                </span>
              ) : (
                <span key={index}>{segment.text}</span>
              ),
            )}
          </div>

          {promptVariables(prompt.body).length > 0 && (
            <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <span className="size-2.5 rounded-[3px] border border-warn bg-warn-soft" />
              Fill in the highlighted parts before using
            </div>
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <Link
              to="/prompts/$id/fill"
              params={{ id }}
              search={{}}
              className={cn(
                twoButtons,
                "bg-button hover:bg-button-hover text-button-foreground hover:text-button-foreground",
              )}
            >
              <PencilIcon size={17} />
              Fill in &amp; copy
            </Link>
            {canCreateAnyTask(me) && (
              <Link
                to="/tasks/new"
                search={{ prompt: id }}
                className={cn(
                  twoButtons,
                  "border border-border bg-card text-foreground hover:text-foreground",
                )}
              >
                <TasksIcon size={17} />
                Assign as task
              </Link>
            )}
          </div>

          <section className="mt-1 flex flex-col gap-2.5">
            <h2 className="text-sm font-semibold text-muted-foreground">Version history</h2>
            <div className="flex flex-col rounded-lg border border-border bg-card">
              {prompt.versions.map((version, index) => {
                const current = version.version === prompt.currentVersion;
                return (
                  <div
                    key={version.id}
                    data-testid="prompt-version"
                    className={cn(
                      "flex items-center gap-3 px-3.5 py-3",
                      index > 0 && "border-t border-muted",
                    )}
                  >
                    <span
                      className={cn(
                        "flex h-[26px] w-[34px] flex-none items-center justify-center rounded-xs text-xs font-bold",
                        current ? "bg-primary text-primary-foreground" : "bg-accent text-link",
                      )}
                    >
                      v{version.version}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <div className="text-base font-semibold">
                        {version.note ?? (version.version === 1 ? "Created" : "Edited")}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {whoName(version.authorId, version.authorName)}
                        {version.via && " "}
                        <ViaClaude via={version.via} /> ·{" "}
                        {formatZonedDateTime(version.createdAt, timeZone)}
                      </div>
                      <div
                        data-testid="prompt-version-results"
                        className="text-xs text-muted-foreground"
                      >
                        {resultsLine(version.results)}
                      </div>
                    </div>
                    {current ? (
                      <span className="flex-none px-2.5 text-sm font-semibold text-link">
                        Current
                      </span>
                    ) : (
                      canEdit && (
                        <button
                          type="button"
                          aria-label={`Restore v${version.version}`}
                          disabled={restore.isPending}
                          onClick={() => restore.mutate(version.version)}
                          className="min-h-11 flex-none cursor-pointer px-2.5 text-sm font-semibold text-link disabled:opacity-50"
                        >
                          Restore
                        </button>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {canEdit && (
            <button
              type="button"
              onClick={() => {
                if (window.confirm(`Archive "${prompt.title}"? It leaves the library.`)) {
                  archive.mutate();
                }
              }}
              className="min-h-11 cursor-pointer self-start text-sm font-semibold text-danger"
            >
              Archive this prompt
            </button>
          )}
          {(restore.isError || archive.isError) && (
            <ErrorNote
              error={restore.error ?? archive.error}
              fallback="Couldn't save that. Try again."
            />
          )}
        </div>
      )}
    </div>
  );
}
