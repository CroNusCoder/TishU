import {
  ApiError,
  createGuideResponseSchema,
  GUIDE_BODY_MAX_BYTES,
  type GuideDetail,
  guideSaveResponseSchema,
  utf8Bytes,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { Markdown } from "@/components/Markdown";
import { api } from "@/lib/api";
import { guideProse, guidesQuery, invalidateGuides, sizeText } from "@/lib/guides";
import { useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

const fieldLabel = "text-sm font-semibold text-muted-foreground";
const textInput = "h-12 rounded-md border border-border bg-card px-3.5 text-md text-foreground";
const TEAM = "team";

/**
 * New guide, and Edit guide when given one. No design for this: it follows PromptForm, with Write and Preview tabs so
 * the Markdown can be checked before saving. Projects offered are the ones they may write guides for.
 */
export function GuideForm({
  guide,
  initialProjectId,
}: {
  guide?: GuideDetail;
  initialProjectId?: string | undefined;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const list = useQuery(guidesQuery);
  const [title, setTitle] = useState(guide?.title ?? "");
  const [body, setBody] = useState(guide?.body ?? "");
  const [place, setPlace] = useState(guide ? (guide.projectId ?? TEAM) : (initialProjectId ?? ""));
  const [tab, setTab] = useState<"write" | "preview">("write");

  const canCreate = list.data?.canCreate;
  const places = [
    ...(canCreate?.team || guide?.projectId === null ? [{ id: TEAM, name: "Whole team" }] : []),
    ...(me?.projects ?? []).filter(
      (project) => canCreate?.projectIds.includes(project.id) || project.id === guide?.projectId,
    ),
  ];
  const chosen = places.some((p) => p.id === place) ? place : (places[0]?.id ?? "");
  const bytes = utf8Bytes(body);
  const tooBig = bytes > GUIDE_BODY_MAX_BYTES;

  const save = useMutation({
    mutationFn: async () => {
      const projectId = chosen === TEAM ? null : chosen;
      if (!guide) {
        return (
          await api.post(createGuideResponseSchema, "/api/guides", { projectId, title, body })
        ).id;
      }
      await api.patch(guideSaveResponseSchema, `/api/guides/${guide.id}`, {
        title,
        body,
        ...(projectId !== guide.projectId && { projectId }),
      });
      return guide.id;
    },
    onSuccess: async (id) => {
      await invalidateGuides(queryClient, id);
      await navigate({ to: "/guides/$id", params: { id } });
    },
  });
  const conflict = save.error instanceof ApiError && save.error.status === 409;

  const tabButton = (on: boolean) =>
    cn(
      "min-h-11 flex-1 cursor-pointer rounded-sm text-base font-semibold",
      on ? "bg-accent text-foreground" : "text-muted-foreground",
    );

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (title.trim() && chosen && !tooBig) save.mutate();
      }}
      className="mx-auto flex h-full w-full max-w-2xl flex-col bg-background"
    >
      <header className="flex items-center justify-between px-3 pt-4 pb-2">
        <Link
          to={guide ? "/guides/$id" : "/guides"}
          {...(guide ? { params: { id: guide.id } } : {})}
          className="flex min-h-11 items-center px-2 text-md font-semibold no-underline"
        >
          Cancel
        </Link>
        <h1 className="text-[17px] font-bold">{guide ? "Edit guide" : "New guide"}</h1>
        <span className="w-[66px]" />
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-5 pt-1 pb-5">
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Title</span>
          <input
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={textInput}
          />
        </label>
        <label className="flex flex-col gap-1.5">
          <span className={fieldLabel}>Where it belongs</span>
          <select
            value={chosen}
            onChange={(e) => setPlace(e.target.value)}
            className={textInput}
            disabled={places.length === 0}
          >
            {places.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <span className="text-sm text-muted-foreground">
            {chosen === TEAM
              ? "Everyone on the team can read it. It shows on a task only when someone picks it."
              : "Tasks in this project, and in projects under it with no guide of their own, show it."}
          </span>
        </label>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-3">
            <span id="guide-text-label" className={fieldLabel}>
              Guide
            </span>
            <span
              id="guide-size"
              className={cn(
                "text-xs",
                tooBig ? "font-semibold text-danger" : "text-muted-foreground",
              )}
            >
              {sizeText(bytes)}
            </span>
          </div>
          <div
            role="tablist"
            aria-label="Write or preview"
            className="grid grid-cols-2 gap-1 rounded-md border border-border bg-card p-1"
          >
            <button
              type="button"
              role="tab"
              aria-selected={tab === "write"}
              onClick={() => setTab("write")}
              className={tabButton(tab === "write")}
            >
              Write
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "preview"}
              onClick={() => setTab("preview")}
              className={tabButton(tab === "preview")}
            >
              Preview
            </button>
          </div>
          {tab === "write" ? (
            <>
              <textarea
                aria-labelledby="guide-text-label"
                aria-describedby="guide-size guide-help"
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={"## Before you start\n\n1. First step\n2. Next step"}
                className="min-h-[300px] rounded-md border border-border bg-card px-3.5 py-3 font-mono text-sm leading-[1.6] text-foreground"
              />
              <span id="guide-help" className="text-sm text-muted-foreground">
                Markdown: ## for a heading, 1. for steps, **bold**, `code`, ``` for a block of code.
              </span>
            </>
          ) : (
            <div
              data-testid="guide-preview"
              className="min-h-[300px] rounded-md border border-border bg-card px-3.5 py-3"
            >
              {body.trim() ? (
                <Markdown source={body} className={guideProse} />
              ) : (
                <p className="text-muted-foreground">Nothing to preview yet.</p>
              )}
            </div>
          )}
        </div>
        {tooBig && (
          <p role="alert" className="text-sm text-danger">
            Guides can be up to 100 KB. Split this one into two guides.
          </p>
        )}
        {save.isError && (
          <p role="alert" className="text-sm text-danger">
            {conflict
              ? "Someone else saved this guide while you were editing. Copy your text, reload, and add your changes again."
              : "That didn't save. Check your connection and try again."}
          </p>
        )}
      </div>
      <div className="border-t border-border bg-background px-5 pt-3 pb-[calc(20px+env(safe-area-inset-bottom))]">
        <button
          type="submit"
          disabled={save.isPending || !title.trim() || !chosen || tooBig}
          className="h-[52px] w-full cursor-pointer rounded-lg bg-button text-[16px] font-semibold text-button-foreground hover:bg-button-hover disabled:opacity-50"
        >
          {guide ? "Save changes" : "Add guide"}
        </button>
      </div>
    </form>
  );
}
