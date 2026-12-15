import type { PreReview, PreReviewVerdict } from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";
import { fetchPreReview } from "@/lib/ai";
import { cn } from "@/lib/utils";

// Step 4.05: no design file. Built from the tokens and the review panel's rounds; screenshots wait for the owner.
// It's advice: it has no buttons, decides nothing and never moves the task.

const VERDICTS: Record<PreReviewVerdict, { label: string; tone: string }> = {
  addressed: { label: "Covered", tone: "bg-ok-soft text-ok" },
  not_mentioned: { label: "Not mentioned", tone: "bg-warn-soft text-warn" },
  unclear: { label: "Unclear", tone: "bg-muted text-muted-foreground" },
};

/** The points and questions. Shared by the reviewer's section and the hand-in check. */
export function PreReviewBody({ preReview }: { preReview: PreReview }) {
  const { points, questions } = preReview;
  return (
    <div className="flex flex-col gap-3">
      {points.length === 0 ? (
        <p className="text-base text-muted-foreground">
          This task has no checklist and no description of what done looks like, so there was
          nothing to check point by point.
        </p>
      ) : (
        <ul className="flex flex-col gap-2.5" aria-label="Points checked">
          {points.map((point, i) => {
            const verdict = VERDICTS[point.verdict];
            return (
              <li key={i} data-testid="pre-review-point" className="flex flex-col gap-1">
                <span className="flex items-start gap-2 text-base">
                  <span
                    className={cn(
                      "mt-0.5 flex-none rounded-xs px-1.5 py-0.5 text-xs font-semibold",
                      verdict.tone,
                    )}
                  >
                    {verdict.label}
                  </span>
                  <span className="min-w-0 break-words">{point.point}</span>
                </span>
                {point.evidence && (
                  <q className="border-l-2 border-border pl-2.5 text-sm text-muted-foreground">
                    {point.evidence}
                  </q>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {questions.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h4 className="text-sm font-semibold">Questions to ask</h4>
          <ul className="flex list-disc flex-col gap-1 pl-5 text-base">
            {questions.map((question, i) => (
              <li key={i} className="break-words">
                {question}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const ADVICE =
  "Checked against the checklist and what done looks like, from the note only. Links and files weren't opened. It's advice: the decision is yours.";

/** The reviewer's pre-review of the latest hand-in. Asked for once per round and kept for the visit. */
export function PreReviewSection({ taskId, round }: { taskId: string; round: number }) {
  const query = useQuery({
    queryKey: ["pre-review", taskId, round],
    queryFn: () => fetchPreReview(taskId),
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
  });
  return (
    <section
      aria-labelledby="pre-review-title"
      className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 id="pre-review-title" className="text-base font-semibold">
          Pre-review
        </h3>
        <span className="rounded-xs bg-muted px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
          AI advice
        </span>
      </div>
      <p className="text-sm text-muted-foreground">{ADVICE}</p>
      {query.isPending && <ListSkeleton rows={3} />}
      {query.isError && (
        <ErrorNote error={query.error} fallback="The pre-review isn't available right now." />
      )}
      {query.data && <PreReviewBody preReview={query.data.preReview} />}
    </section>
  );
}
