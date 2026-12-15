import {
  can,
  GALLERY_CATEGORIES,
  GALLERY_CATEGORY_LABELS,
  GALLERY_SUMMARY_MAX,
  type GalleryCategory,
  type GalleryCopy,
  galleryListResponseSchema,
  galleryPath,
  galleryPreviewResponseSchema,
  type GallerySubmission,
  gallerySubmissionsResponseSchema,
  galleryTemplateResponseSchema,
  okResponseSchema,
  queryKeys,
  submitGalleryResponseSchema,
  type Template,
  useGalleryResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { Markdown } from "@/components/Markdown";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { actorOf, meQuery, useMe } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 5.11: the public template gallery. Anyone can browse it and search engines may list it; what it shows is
// only the scrubbed public copy an operator approved. Signed in with the right to manage templates, "Use this
// template" copies one into the team; signed out, it goes to sign-in and comes back here.

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-lg bg-button px-4 text-base font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-lg border border-border px-4 text-base font-semibold text-foreground no-underline hover:bg-muted disabled:cursor-default disabled:opacity-60";
const fieldLabel = "flex flex-col gap-1 text-sm font-semibold text-muted-foreground";
const field =
  "min-h-11 w-full rounded-md border border-border bg-background px-3 text-base text-foreground";

const stepCount = (count: number) => (count === 1 ? "1 step" : `${count} steps`);
const usesLine = (uses: number) => (uses === 1 ? "Used by 1 team" : `Used by ${uses} teams`);
const kindLabel = (kind: GalleryCopy["kind"]) => (kind === "playbook" ? "Playbook" : "Template");

function GalleryFrame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col items-center bg-background px-4 py-8 text-foreground">
      <main className="flex w-full max-w-2xl flex-1 flex-col gap-5">{children}</main>
      <a href="/" className="mt-10 flex min-h-11 items-center text-sm text-muted-foreground">
        Made with TishU
      </a>
    </div>
  );
}

/** The steps of a public copy: when, what, the checklist and the guide. Used by the page, the preview and operators. */
export function GallerySteps({ copy }: { copy: GalleryCopy }) {
  return (
    <ol className="flex flex-col gap-3" aria-label="Steps">
      {copy.steps.map((step, index) => (
        <li key={index} className={card} data-testid="gallery-step">
          <div className="flex items-start gap-3">
            <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-sm text-muted-foreground">
              Day {step.dayOffset + 1}
            </span>
            <h3 className="min-w-0 text-base font-semibold break-words">{step.title}</h3>
          </div>
          {step.description && (
            <Markdown source={step.description} className="text-base leading-normal" />
          )}
          {step.checklist.length > 0 && (
            <ul className="flex flex-col gap-1 text-base" aria-label="Checklist">
              {step.checklist.map((item, i) => (
                <li key={i} className="flex gap-2">
                  <span aria-hidden className="text-muted-foreground">
                    ☐
                  </span>
                  <span className="min-w-0 break-words">{item}</span>
                </li>
              ))}
            </ul>
          )}
          {step.guide && (
            <details className="rounded-md bg-muted px-3 py-2">
              <summary className="flex min-h-11 cursor-pointer items-center text-base font-semibold">
                Guide: {step.guide.title}
              </summary>
              <Markdown source={step.guide.bodyMd} className="pb-2 text-base leading-normal" />
            </details>
          )}
        </li>
      ))}
    </ol>
  );
}

/** `/gallery`: approved templates, most used first, filtered by one category. */
export function GalleryIndex({ category }: { category?: GalleryCategory }) {
  const list = useQuery({
    queryKey: queryKeys.gallery(category),
    queryFn: () =>
      api.get(
        galleryListResponseSchema,
        category ? `/api/public/gallery?category=${category}` : "/api/public/gallery",
      ),
  });
  const chips: { id?: GalleryCategory; label: string }[] = [
    { label: "All" },
    ...GALLERY_CATEGORIES.map((id) => ({ id, label: GALLERY_CATEGORY_LABELS[id] })),
  ];
  return (
    <GalleryFrame>
      <title>Template gallery · TishU</title>
      <meta
        name="description"
        content="Ready-made templates and onboarding playbooks for small teams, shared by teams on TishU."
      />
      <header className="flex flex-col gap-1">
        <h1 className="text-title font-bold tracking-[-0.02em]">Template gallery</h1>
        <p className="text-base text-muted-foreground">
          Ready-made sets of tasks and onboarding playbooks, shared by small teams.
        </p>
      </header>
      <nav aria-label="Categories" className="flex gap-2 overflow-x-auto pb-1">
        {chips.map((chip) => {
          const on = chip.id === category;
          return (
            <Link
              key={chip.label}
              to="/gallery"
              search={chip.id ? { category: chip.id } : {}}
              aria-current={on ? "page" : undefined}
              className={cn(
                "flex min-h-11 shrink-0 items-center rounded-full border px-4 text-base no-underline",
                on
                  ? "border-transparent bg-button font-semibold text-button-foreground hover:text-button-foreground"
                  : "border-border text-foreground hover:bg-muted",
              )}
            >
              {chip.label}
            </Link>
          );
        })}
      </nav>
      {list.isPending && <ListSkeleton />}
      {list.isError && (
        <ErrorNote
          error={list.error}
          fallback="We couldn't load the gallery just now. Try again in a minute."
          className="text-base"
        />
      )}
      {list.data && list.data.templates.length === 0 && (
        <p className="text-base text-muted-foreground">Nothing here yet.</p>
      )}
      <ul className="flex flex-col gap-3">
        {list.data?.templates.map((item) => (
          <li key={item.publicId}>
            <Link
              to="/gallery/$publicId"
              params={{ publicId: item.publicId }}
              className={cn(card, "text-foreground no-underline hover:bg-muted")}
              data-testid="gallery-item"
            >
              <span className="text-sm text-muted-foreground">
                {GALLERY_CATEGORY_LABELS[item.category]} · {kindLabel(item.kind)}
              </span>
              <span className="text-md font-semibold break-words">{item.title}</span>
              {item.summary && (
                <span className="text-base leading-normal break-words text-muted-foreground">
                  {item.summary}
                </span>
              )}
              <span className="text-sm text-muted-foreground">
                {stepCount(item.steps)} · {usesLine(item.uses)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </GalleryFrame>
  );
}

function UseThisTemplate({ publicId }: { publicId: string }) {
  const me = useQuery(meQuery);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const use = useMutation({
    mutationFn: () =>
      api.post(useGalleryResponseSchema, `/api/gallery/use/${encodeURIComponent(publicId)}`, {}),
    onSuccess: async ({ templateId }) => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.templates });
      await navigate({ to: "/templates/$id/edit", params: { id: templateId } });
    },
  });
  if (me.isPending) return null;
  if (!me.data) {
    const back = encodeURIComponent(galleryPath(publicId));
    return (
      <a href={`/signin?returnTo=${back}`} className={primary}>
        Sign in to use this template
      </a>
    );
  }
  const actor = actorOf(me.data);
  if (actor === null || !can(actor, "manage_templates")) {
    return (
      <p className="text-base text-muted-foreground">
        An owner, admin or lead on your team can add this template.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        className={primary}
        disabled={use.isPending}
        onClick={() => use.mutate()}
      >
        Use this template
      </button>
      <p className="text-sm text-muted-foreground">
        It&apos;s copied into {me.data.team.name} for you to change. Nothing is assigned yet.
      </p>
      {use.isError && (
        <ErrorNote
          error={use.error}
          fallback="That didn't work. Try again."
          className="text-base"
        />
      )}
    </div>
  );
}

function ReportButton({ publicId }: { publicId: string }) {
  const report = useMutation({
    mutationFn: () =>
      api.post(okResponseSchema, `/api/public/gallery/${encodeURIComponent(publicId)}/report`, {}),
  });
  if (report.isSuccess) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Thanks. We&apos;ll take a look.
      </p>
    );
  }
  return (
    <button
      type="button"
      disabled={report.isPending}
      onClick={() => {
        if (window.confirm("Report this template to the people who run TishU?")) report.mutate();
      }}
      className="flex min-h-11 w-fit cursor-pointer items-center text-sm font-semibold text-muted-foreground"
    >
      Report this template
    </button>
  );
}

/** `/gallery/$publicId`: one approved template, in full. */
export function GalleryTemplatePage({ publicId }: { publicId: string }) {
  const result = useQuery({
    queryKey: queryKeys.galleryTemplate(publicId),
    queryFn: () =>
      api.get(galleryTemplateResponseSchema, `/api/public/gallery/${encodeURIComponent(publicId)}`),
    retry: false,
  });
  const template = result.data?.template;
  return (
    <GalleryFrame>
      <Link
        to="/gallery"
        className="-ml-1 flex min-h-11 w-fit items-center px-1 text-base font-semibold"
      >
        ← All templates
      </Link>
      {result.isPending && <ListSkeleton />}
      {result.isError && (
        <>
          <h1 className="text-title font-bold tracking-[-0.02em]">Not in the gallery</h1>
          <ErrorNote
            error={result.error}
            fallback="This template isn't in the gallery. It may have been taken down."
            className="text-base"
          />
        </>
      )}
      {template && (
        <>
          <title>{`${template.title} · TishU template gallery`}</title>
          {template.summary && <meta name="description" content={template.summary} />}
          <header className="flex flex-col gap-1">
            <p className="text-sm text-muted-foreground">
              {GALLERY_CATEGORY_LABELS[template.category]} · {kindLabel(template.kind)}
            </p>
            <h1 className="text-title font-bold tracking-[-0.02em] break-words">
              {template.title}
            </h1>
            {template.summary && (
              <p className="text-base leading-normal break-words">{template.summary}</p>
            )}
            <p className="text-sm text-muted-foreground">
              {stepCount(template.steps.length)} · {usesLine(template.uses)}
            </p>
          </header>
          <UseThisTemplate publicId={publicId} />
          <GallerySteps copy={template} />
          <ReportButton publicId={publicId} />
        </>
      )}
    </GalleryFrame>
  );
}

const STATUS_WORDS: Record<GallerySubmission["status"], string> = {
  pending: "Waiting for review",
  approved: "In the gallery",
  rejected: "Not accepted",
  removed: "Taken down",
};

/**
 * On the Templates screen, for owners and admins: send the picked template to the gallery. They see exactly what
 * will be public before they send it; the server builds the copy again from the template, so the preview is the copy.
 */
export function ShareToGallery({ template }: { template: Template }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<GalleryCategory>(
    template.playbook ? "onboarding" : "operations",
  );
  const [summary, setSummary] = useState("");
  const body = { templateId: template.id, category, summary: summary.trim() };
  const preview = useMutation({
    mutationFn: () => api.post(galleryPreviewResponseSchema, "/api/gallery/preview", body),
  });
  const submit = useMutation({
    mutationFn: () => api.post(submitGalleryResponseSchema, "/api/gallery", body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.gallerySubmissions }),
  });

  if (!open) {
    return (
      <button type="button" className={cn(secondary, "w-fit")} onClick={() => setOpen(true)}>
        Share to the public gallery
      </button>
    );
  }
  if (submit.isSuccess) {
    return (
      <p role="status" className="text-base text-ok">
        Sent for review. It&apos;s listed only once someone at TishU approves it.
      </p>
    );
  }
  return (
    <section className={card} aria-label="Share to the public gallery">
      <h2 className="text-md font-semibold">Share to the public gallery</h2>
      <p className="text-base leading-normal text-muted-foreground">
        Anyone will be able to see it. Names of people, projects and your team, links, emails and
        phone numbers are taken out, and prompts, assignees and repeats aren&apos;t included.
      </p>
      <label className={fieldLabel}>
        Category
        <select
          className={field}
          value={category}
          onChange={(event) => {
            setCategory(event.target.value as GalleryCategory);
            preview.reset();
          }}
        >
          {GALLERY_CATEGORIES.map((id) => (
            <option key={id} value={id}>
              {GALLERY_CATEGORY_LABELS[id]}
            </option>
          ))}
        </select>
      </label>
      <label className={fieldLabel}>
        What it&apos;s for (optional)
        <textarea
          className={cn(field, "min-h-[88px] py-2")}
          maxLength={GALLERY_SUMMARY_MAX}
          value={summary}
          onChange={(event) => {
            setSummary(event.target.value);
            preview.reset();
          }}
        />
      </label>
      {!preview.isSuccess && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={primary}
            disabled={preview.isPending}
            onClick={() => preview.mutate()}
          >
            Preview the public copy
          </button>
          <button type="button" className={secondary} onClick={() => setOpen(false)}>
            Cancel
          </button>
        </div>
      )}
      {preview.isError && (
        <ErrorNote
          error={preview.error}
          fallback="Couldn't make the preview. Try again."
          className="text-base"
        />
      )}
      {preview.data && (
        <div className="flex flex-col gap-3" data-testid="gallery-preview">
          <p className="text-sm font-semibold text-muted-foreground">
            This is exactly what will be public:
          </p>
          <h3 className="text-md font-semibold break-words">{preview.data.copy.title}</h3>
          {preview.data.copy.summary && (
            <p className="text-base break-words">{preview.data.copy.summary}</p>
          )}
          <GallerySteps copy={preview.data.copy} />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              disabled={submit.isPending}
              onClick={() => submit.mutate()}
            >
              Send for review
            </button>
            <button type="button" className={secondary} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
          {submit.isError && (
            <ErrorNote
              error={submit.error}
              fallback="Couldn't send it. Try again."
              className="text-base"
            />
          )}
        </div>
      )}
    </section>
  );
}

/** What this team has sent to the gallery, with its state, and a way to take one back. */
export function GallerySubmissions() {
  const me = useMe();
  const queryClient = useQueryClient();
  const actor = actorOf(me);
  const allowed = actor !== null && can(actor, "submit_to_gallery");
  const list = useQuery({
    queryKey: queryKeys.gallerySubmissions,
    queryFn: () => api.get(gallerySubmissionsResponseSchema, "/api/gallery/mine"),
    enabled: allowed,
  });
  const withdraw = useMutation({
    mutationFn: (id: string) =>
      api.post(okResponseSchema, `/api/gallery/${encodeURIComponent(id)}/withdraw`, {}),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.gallerySubmissions }),
  });
  const submissions = list.data?.submissions ?? [];
  if (!allowed || submissions.length === 0) return null;
  return (
    <section className="flex flex-col gap-2" aria-label="Sent to the gallery">
      <h2 className="text-md font-semibold">Sent to the gallery</h2>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
        {submissions.map((item) => (
          <li
            key={item.id}
            className="flex min-h-11 flex-wrap items-center justify-between gap-2 px-3 py-2"
            data-testid="gallery-submission"
          >
            <span className="min-w-0 flex-1 break-words">
              {item.status === "approved" ? (
                <Link to="/gallery/$publicId" params={{ publicId: item.publicId }}>
                  {item.title}
                </Link>
              ) : (
                item.title
              )}
              <span className="block text-sm text-muted-foreground">
                {STATUS_WORDS[item.status]}
                {item.status === "approved" && ` · ${usesLine(item.uses)}`}
              </span>
            </span>
            {(item.status === "pending" || item.status === "approved") && (
              <button
                type="button"
                disabled={withdraw.isPending}
                onClick={() => {
                  if (window.confirm(`Take "${item.title}" out of the gallery?`)) {
                    withdraw.mutate(item.id);
                  }
                }}
                className="min-h-11 cursor-pointer text-sm font-semibold text-danger"
              >
                Withdraw
              </button>
            )}
          </li>
        ))}
      </ul>
      {withdraw.isError && (
        <ErrorNote error={withdraw.error} fallback="Couldn't withdraw it. Try again." />
      )}
    </section>
  );
}
