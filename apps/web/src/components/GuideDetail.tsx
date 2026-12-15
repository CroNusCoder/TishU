import {
  formatTimeAgo,
  formatZonedDateTime,
  guideSaveResponseSchema,
  guideVersionBodySchema,
  okResponseSchema,
  queryKeys,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { BackIcon } from "@/components/icons";
import { Markdown } from "@/components/Markdown";
import { RewriteBar, RewriteResult, useRewrite } from "@/components/AiRewrite";
import { GuideGaps } from "@/components/AskTask";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { guideProse, guideQuery, invalidateGuides } from "@/lib/guides";
import { useTeamTimeZone } from "@/lib/me";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";
import { ViaClaude } from "./Via";

/** One guide: its text, where it lives, its versions. No design: it follows PromptDetail's layout. */
export function GuideDetail({ id }: { id: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const timeZone = useTeamTimeZone();
  const query = useQuery(guideQuery(id));
  const guide = query.data;
  // Step 4.03: guides are where a reading language helps most, so "Read in …" comes first.
  const rewrite = useRewrite({ kind: "guide", id });
  // An old version to read before restoring it.
  const [viewing, setViewing] = useState<number | null>(null);
  const old = useQuery({
    queryKey: [...queryKeys.guide(id), "version", viewing],
    enabled: viewing !== null,
    queryFn: () => api.get(guideVersionBodySchema, `/api/guides/${id}/versions/${viewing}`),
  });

  const restore = useMutation({
    mutationFn: (version: number) =>
      api.post(guideSaveResponseSchema, `/api/guides/${id}/restore`, { version }),
    onSuccess: () => setViewing(null),
    onSettled: () => invalidateGuides(queryClient, id),
  });
  const archive = useMutation({
    mutationFn: () => api.post(okResponseSchema, `/api/guides/${id}/archive`),
    onSuccess: async () => {
      await invalidateGuides(queryClient);
      queryClient.removeQueries({ queryKey: queryKeys.guide(id) });
      await navigate({ to: "/guides" });
    },
  });

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col">
      <header className="flex items-center justify-between px-3 pt-4 pb-2">
        <Link
          to="/guides"
          className="flex min-h-11 items-center gap-1 px-2 text-md font-semibold no-underline"
        >
          <BackIcon size={20} />
          Guides
        </Link>
        {guide?.can.edit && (
          <Link
            to="/guides/$id/edit"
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
          fallback="We couldn't find that guide. It may have been archived, or it's in a project you can't open."
          className="px-5 text-base"
        />
      )}

      {guide && (
        <div className="flex flex-col gap-4 px-5 pb-6">
          <div className="flex flex-col gap-2">
            <h1 className="text-stat font-bold tracking-[-0.02em] break-words">{guide.title}</h1>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <span className="rounded-xs bg-accent px-2 py-[3px] text-xs font-semibold text-link">
                {guide.projectName ?? "Whole team"}
              </span>
              <span>
                v{guide.version} · {guide.updatedByName},{" "}
                {formatTimeAgo(guide.updatedAt, query.dataUpdatedAt)}
              </span>
              <span>
                · picked for {guide.usedInTasks} {guide.usedInTasks === 1 ? "task" : "tasks"}
              </span>
            </div>
          </div>

          <RewriteBar rewrite={rewrite} />
          <RewriteResult rewrite={rewrite} />

          <article
            hidden={rewrite.shown !== null}
            data-testid="guide-body"
            className="rounded-lg border border-border bg-card p-4 break-words"
          >
            {guide.body.trim() ? (
              <Markdown source={guide.body} className={guideProse} />
            ) : (
              <p className="text-muted-foreground">This guide is empty.</p>
            )}
          </article>

          <GuideGaps guideId={id} timeZone={timeZone} />

          <section className="mt-1 flex flex-col gap-2.5" aria-labelledby="guide-versions">
            <h2 id="guide-versions" className="text-sm font-semibold text-muted-foreground">
              Version history
            </h2>
            <div className="flex flex-col rounded-lg border border-border bg-card">
              {guide.versions.map((version, index) => {
                const current = version.version === guide.version;
                const open = viewing === version.version;
                return (
                  <div
                    key={version.version}
                    data-testid="guide-version"
                    className={cn("flex flex-col", index > 0 && "border-t border-muted")}
                  >
                    <div className="flex items-center gap-3 px-3.5 py-3">
                      <span
                        className={cn(
                          "flex h-[26px] min-w-[34px] flex-none items-center justify-center rounded-xs px-1 text-xs font-bold",
                          current ? "bg-primary text-primary-foreground" : "bg-accent text-link",
                        )}
                      >
                        v{version.version}
                      </span>
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="text-base font-semibold">
                          {version.version === 1 ? "Written" : "Edited"} by {version.updatedByName}
                          {version.via && " "}
                          <ViaClaude via={version.via} className="font-normal" />
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {formatZonedDateTime(version.at, timeZone)}
                        </div>
                      </div>
                      {current ? (
                        <span className="flex-none px-2.5 text-sm font-semibold text-link">
                          Current
                        </span>
                      ) : (
                        <button
                          type="button"
                          aria-expanded={open}
                          aria-label={`${open ? "Hide" : "Read"} v${version.version}`}
                          onClick={() => setViewing(open ? null : version.version)}
                          className="min-h-11 flex-none cursor-pointer px-2.5 text-sm font-semibold text-link"
                        >
                          {open ? "Hide" : "Read"}
                        </button>
                      )}
                    </div>
                    {open && (
                      <div className="flex flex-col gap-3 border-t border-muted bg-background px-3.5 py-3">
                        {old.isPending && <ListSkeleton rows={2} />}
                        {old.isError && (
                          <ErrorNote error={old.error} fallback="Couldn't load that version." />
                        )}
                        {old.data && <Markdown source={old.data.body} className={guideProse} />}
                        {guide.can.edit && old.data && (
                          <button
                            type="button"
                            disabled={restore.isPending}
                            onClick={() => restore.mutate(version.version)}
                            className="min-h-11 cursor-pointer self-start rounded-md border border-border bg-card px-3.5 text-sm font-semibold text-foreground disabled:opacity-50"
                          >
                            Restore v{version.version}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {guide.can.edit && (
            <button
              type="button"
              onClick={() => {
                if (
                  window.confirm(
                    `Archive "${guide.title}"? It leaves the library and every task it shows on.`,
                  )
                ) {
                  archive.mutate();
                }
              }}
              className="min-h-11 cursor-pointer self-start text-sm font-semibold text-danger"
            >
              Archive this guide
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
