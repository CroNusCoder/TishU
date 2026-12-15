import {
  type DraftSection,
  formatBlockedFor,
  formatGoalChange,
  formatWeekRange,
  formatZonedDateTime,
  formatZonedWeekdayDay,
  queryKeys,
  sectionsToNotes,
  type UpdateFact,
  type WeeklyReviewDetail,
  weeklyReviewDetailSchema,
  weeklyReviewsResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { BackIcon } from "@/components/icons";
import { ErrorNote } from "@/components/ErrorNote";
import { GoalBar, GoalStatusBadge } from "@/components/Goals";
import { Markdown } from "@/components/Markdown";
import { ListSkeleton } from "@/components/Skeleton";
import { RiskRadar } from "@/components/RiskRadar";
import { FactList, NumberSources } from "@/components/Updates";
import { api } from "@/lib/api";
import { useAiAvailable } from "@/lib/ai";
import { useCan, useTeamTimeZone } from "@/lib/me";
import { fetchReviewSummary } from "@/lib/updates";

// Step 3.02: the weekly review. No design file: built from the tokens and the Certificates screens.

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";
const sectionTitle = "text-md font-semibold text-foreground";
const muted = "text-base text-muted-foreground";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-button px-4 text-md font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground disabled:cursor-default disabled:opacity-60";

export const weeklyReviewsQuery = {
  queryKey: queryKeys.weeklyReviews,
  queryFn: () => api.get(weeklyReviewsResponseSchema, "/api/reviews"),
};

const weeklyReviewQuery = (id: string) => ({
  queryKey: queryKeys.weeklyReview(id),
  queryFn: () => api.get(weeklyReviewDetailSchema, `/api/reviews/${id}`),
});

function Draft() {
  return (
    <span className="rounded-md bg-warn-soft px-2 py-0.5 text-sm font-semibold text-warn">
      Draft
    </span>
  );
}

export function WeeklyReviewsScreen() {
  const list = useQuery(weeklyReviewsQuery);
  const canWriteUpdates = useCan("manage_updates");
  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <h1 className="text-title font-bold tracking-[-0.02em]">Weekly review</h1>
      <p className={`${muted} max-w-xl`}>
        Each Monday, last week is put together from the team's work: what was approved, what
        slipped, and where people were stuck.
        {list.data?.canManage &&
          " You add notes and publish it; then everyone sees the parts they work on."}
      </p>
      {/* Step 4.08: the monthly note for the team, a mentor or investors. */}
      {canWriteUpdates && (
        <Link
          to="/updates"
          data-testid="updates-link"
          className="flex min-h-11 max-w-xl items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 text-base font-semibold text-foreground no-underline hover:bg-muted hover:text-foreground"
        >
          <span>Monthly updates</span>
          <span className="text-sm font-normal text-muted-foreground">
            For the team, a mentor or investors
          </span>
        </Link>
      )}
      {/* Step 4.07: last week is behind you; this is what could slip in the one ahead. */}
      <RiskRadar className="max-w-xl" />
      {list.isPending && <ListSkeleton className="max-w-xl" />}
      {list.isError && (
        <ErrorNote
          error={list.error}
          fallback="We couldn't load the reviews. Reload to try again."
        />
      )}
      {list.data && list.data.reviews.length === 0 && (
        <p className={`${muted} max-w-xl`} data-testid="reviews-empty">
          {list.data.canManage
            ? "No review yet. The first is put together on Monday morning, for the week before."
            : "Nothing published yet. When last week's review is published, it appears here."}
        </p>
      )}
      {list.data && list.data.reviews.length > 0 && (
        <ul className="flex max-w-xl flex-col divide-y divide-border rounded-lg border border-border bg-card">
          {list.data.reviews.map((review) => (
            <li key={review.id}>
              <Link
                to="/review/$id"
                params={{ id: review.id }}
                className="flex min-h-11 items-center justify-between gap-3 px-4 py-3 text-base font-semibold text-foreground no-underline hover:bg-muted hover:text-foreground"
              >
                <span>{formatWeekRange(review.weekStart, review.weekEnd)}</span>
                {review.publishedAt === null && <Draft />}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={card} aria-label={title}>
      <h2 className={sectionTitle}>{title}</h2>
      {children}
    </section>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

function Numbers({ review }: { review: WeeklyReviewDetail }) {
  const cells = [
    { label: "Approved", value: String(review.approvedTotal) },
    {
      label: "First time",
      value: review.firstTimeRate === null ? "–" : `${Math.round(review.firstTimeRate * 100)}%`,
    },
    { label: "Slipped", value: `${review.slipped.length}${review.slippedCut ? "+" : ""}` },
  ];
  return (
    <dl className="grid grid-cols-3 gap-3">
      {cells.map((cell) => (
        <div
          key={cell.label}
          className="flex flex-col gap-0.5 rounded-lg border border-border bg-card p-3"
        >
          <dt className="text-sm text-muted-foreground">{cell.label}</dt>
          <dd className="text-title font-bold tracking-[-0.02em] text-foreground">{cell.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Step 4.08: "Draft the summary". Three short paragraphs from the review's own facts, shown with where each number came
 * from. Adding them only fills the notes box; saving and publishing stay the owner's.
 */
function SummaryDraft({
  sections,
  facts,
  onAdd,
  onDiscard,
}: {
  sections: DraftSection[];
  facts: UpdateFact[];
  onAdd: () => void;
  onDiscard: () => void;
}) {
  const dropped = sections.reduce((sum, section) => sum + section.dropped, 0);
  const text = sectionsToNotes(sections);
  return (
    <div
      data-testid="review-summary"
      className="flex flex-col gap-3 rounded-md border border-border bg-background p-3"
    >
      {text === "" ? (
        <p className={muted}>There wasn't enough in this week to draft a summary from.</p>
      ) : (
        sections
          .filter((section) => section.text !== "")
          .map((section) => (
            <p key={section.key} className="text-base text-foreground">
              <span className="font-semibold">{section.heading}. </span>
              {section.text}
            </p>
          ))
      )}
      {dropped > 0 && (
        <p className="text-sm text-muted-foreground">
          {dropped === 1 ? "1 sentence was" : `${dropped} sentences were`} left out because{" "}
          {dropped === 1 ? "its numbers weren't" : "their numbers weren't"} in the review.
        </p>
      )}
      <NumberSources text={text} facts={facts} />
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold text-link">
          All the facts it could use
        </summary>
        <FactList facts={facts} />
      </details>
      <div className="flex flex-wrap gap-2">
        {text !== "" && (
          <button type="button" className={primary} onClick={onAdd}>
            Add to my notes
          </button>
        )}
        <button type="button" className={secondary} onClick={onDiscard}>
          Discard
        </button>
      </div>
    </div>
  );
}

function Notes({ review }: { review: WeeklyReviewDetail }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState(review.notesMd);
  const [publishing, setPublishing] = useState(false);
  const editable = review.publishedAt === null && review.canManage;
  const aiOn = useAiAvailable(editable);
  const summary = useMutation({ mutationFn: () => fetchReviewSummary(review.id) });
  const refresh = (saved: WeeklyReviewDetail) => {
    client.setQueryData(queryKeys.weeklyReview(saved.id), saved);
    void client.invalidateQueries({ queryKey: queryKeys.weeklyReviews });
  };
  const save = useMutation({
    mutationFn: () =>
      api.put(weeklyReviewDetailSchema, `/api/reviews/${review.id}/notes`, { notesMd: draft }),
    onSuccess: refresh,
  });
  const publish = useMutation({
    mutationFn: async () => {
      if (draft !== review.notesMd) {
        await api.put(weeklyReviewDetailSchema, `/api/reviews/${review.id}/notes`, {
          notesMd: draft,
        });
      }
      return api.post(weeklyReviewDetailSchema, `/api/reviews/${review.id}/publish`, {});
    },
    onSuccess: (saved) => {
      setPublishing(false);
      refresh(saved);
    },
  });

  if (!editable) {
    if (review.notesMd === "") return null;
    return (
      <Section title="Notes">
        <Markdown source={review.notesMd} className="text-base" />
      </Section>
    );
  }

  return (
    <Section title="Your notes">
      <label className="flex flex-col gap-1.5">
        <span className={muted}>What you want the team to take from the week. Markdown works.</span>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={5}
          maxLength={10_000}
          className="min-h-11 rounded-md border border-border bg-background p-2 text-base text-foreground"
        />
      </label>
      {aiOn && !summary.data && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={secondary}
            disabled={summary.isPending}
            onClick={() => summary.mutate()}
          >
            {summary.isPending ? "Drafting…" : "Draft the summary"}
          </button>
          <span className="text-sm text-muted-foreground">
            Shipped, slipped and next, from this review's numbers.
          </span>
        </div>
      )}
      {summary.isError && (
        <ErrorNote error={summary.error} fallback="Couldn't draft the summary. Try again later." />
      )}
      {summary.data && (
        <SummaryDraft
          sections={summary.data.sections}
          facts={summary.data.facts}
          onAdd={() => {
            const text = sectionsToNotes(summary.data.sections);
            setDraft((current) =>
              current.trim() === "" ? text : `${current.trimEnd()}\n\n${text}`,
            );
            summary.reset();
          }}
          onDiscard={() => summary.reset()}
        />
      )}
      {(save.isError || publish.isError) && (
        <ErrorNote error={save.error ?? publish.error} fallback="That didn't save. Try again." />
      )}
      {publishing ? (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-background p-3">
          <p className="text-base text-foreground">
            Publish it? Everyone in the team sees the parts they work on, and it can't be changed
            after.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primary}
              disabled={publish.isPending}
              onClick={() => publish.mutate()}
            >
              Publish now
            </button>
            <button type="button" className={secondary} onClick={() => setPublishing(false)}>
              Not yet
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={secondary}
            disabled={save.isPending || draft === review.notesMd}
            onClick={() => save.mutate()}
          >
            {save.isSuccess && draft === review.notesMd ? "Saved" : "Save notes"}
          </button>
          <button type="button" className={primary} onClick={() => setPublishing(true)}>
            Publish
          </button>
        </div>
      )}
    </Section>
  );
}

function ReviewBody({ review }: { review: WeeklyReviewDetail }) {
  const timeZone = useTeamTimeZone();
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <p className={muted}>
        {review.publishedAt === null
          ? `Put together ${formatZonedDateTime(review.compiledAt, timeZone)}. Only owners and admins see it until it's published.`
          : `Published ${formatZonedDateTime(review.publishedAt, timeZone)}${review.publishedBy ? ` by ${review.publishedBy}` : ""}.`}
      </p>
      <Numbers review={review} />
      <Notes key={review.id} review={review} />

      {review.goals.length > 0 && (
        <Section title="Goals">
          <ul className="flex flex-col gap-3">
            {review.goals.map((goal) => (
              <li key={goal.id} className="flex flex-col gap-1">
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 text-base font-semibold break-words text-foreground">
                    {goal.title}
                  </span>
                  <GoalStatusBadge status={goal.status} />
                </div>
                <GoalBar title={goal.title} percent={goal.percent} />
                {formatGoalChange(goal.change) && (
                  <span className="text-sm text-muted-foreground">
                    {formatGoalChange(goal.change)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Approved">
        {review.approved.length === 0 ? (
          <p className={muted}>Nothing was approved that you can see.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {review.approved.map((row) => (
              <li key={`${row.project.id}:${row.person.id}`} className="text-base text-foreground">
                <span className="font-semibold">{row.person.name}</span>, {row.project.name}:{" "}
                {plural(row.count, "task", "tasks")}
                <span className="text-muted-foreground">
                  {row.firstTime > 0 ? ` (${row.firstTime} first time)` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Slipped">
        {review.slipped.length === 0 ? (
          <p className={muted}>Nothing due last week was left open.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {review.slipped.map((task) => (
              <li key={task.id} className="text-base text-foreground">
                <Link to="/tasks/$id" params={{ id: task.id }} className="font-semibold">
                  {task.key && `${task.key} `}
                  {task.title}
                </Link>
                <span className="text-muted-foreground">
                  {" "}
                  · {task.project.name} · {task.assignee?.name ?? "No one"} · was due{" "}
                  {formatZonedWeekdayDay(task.dueAt, timeZone)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {review.slippedCut && (
          <p className={muted}>More slipped than the review keeps; the earliest due are shown.</p>
        )}
      </Section>

      <Section title="Turned red">
        {review.red.length === 0 ? (
          <p className={muted}>No branch you can see turned red.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {review.red.map((row) => (
              <li key={row.project.id} className="text-base text-foreground">
                <span className="font-semibold">{row.project.name}</span>
                <span className="text-muted-foreground">
                  {": "}
                  {[
                    row.longOverdue > 0 &&
                      `${plural(row.longOverdue, "task", "tasks")} more than 2 days overdue`,
                    row.blocked > 0 && `${plural(row.blocked, "person", "people")} blocked`,
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {review.blocked !== null && (
        <Section title="Blocked">
          {review.blocked.length === 0 ? (
            <p className={muted}>Nobody was blocked on your branches.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {review.blocked.map((row) => (
                <li key={`${row.person.id}:${row.fromDay}`} className="text-base text-foreground">
                  <span className="font-semibold">{row.person.name}</span>, {row.project.name}
                  <span className="text-muted-foreground">
                    {row.stillBlocked
                      ? ` · still blocked, ${formatBlockedFor(row.hours)} so far`
                      : ` · blocked for ${formatBlockedFor(row.hours)}`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {review.noCheckins !== null && (
        <Section title="No check-ins">
          {review.noCheckins.length === 0 ? (
            <p className={muted}>Everyone who checks in did, or was away.</p>
          ) : (
            <p className="text-base text-foreground">
              {review.noCheckins.map((person) => person.name).join(", ")}
            </p>
          )}
        </Section>
      )}
    </div>
  );
}

export function WeeklyReviewScreen({ id }: { id: string }) {
  const query = useQuery(weeklyReviewQuery(id));
  const review = query.data;
  return (
    <div className="flex flex-col gap-4 px-5 pt-6 pb-6 md:px-8 md:pt-7 md:pb-10">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/review"
          aria-label="Back to weekly reviews"
          className="flex size-11 items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="text-title font-bold tracking-[-0.02em]">
          {review
            ? `Week of ${formatWeekRange(review.weekStart, review.weekEnd)}`
            : "Weekly review"}
        </h1>
        {review?.publishedAt === null && <Draft />}
      </div>
      {query.isPending && <ListSkeleton className="max-w-xl" />}
      {query.isError && (
        <ErrorNote
          error={query.error}
          fallback="We couldn't load this review. Reload to try again."
        />
      )}
      {review && <ReviewBody review={review} />}
    </div>
  );
}
