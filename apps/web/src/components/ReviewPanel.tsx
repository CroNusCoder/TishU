import {
  ApiError,
  type Attachment,
  MAX_SUBMISSION_FILES,
  MAX_SUBMISSION_LINKS,
  reviewTaskResponseSchema,
  type Submission,
  submitTaskResponseSchema,
  type TaskDetail as Task,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { FileLink } from "@/components/FileLink";
import { Markdown } from "@/components/Markdown";
import { PreReviewBody, PreReviewSection } from "@/components/PreReview";
import { Avatar } from "@/components/TaskBits";
import { aiStatusQuery, fetchPreReviewPreview, useAiAvailable } from "@/lib/ai";
import { api } from "@/lib/api";
import { useMe, useTeamTimeZone } from "@/lib/me";
import { formatRoundTime, readLinks } from "@/lib/review";
import { invalidateTask } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";

const sectionTitle = "text-md font-semibold";
const field =
  "min-h-[96px] w-full rounded-md border border-border bg-card px-3.5 py-3 text-base leading-normal text-foreground";
const primaryButton =
  "min-h-11 cursor-pointer rounded-lg bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:opacity-50";
const quietButton =
  "min-h-11 cursor-pointer rounded-lg border border-border bg-card px-4 text-base font-semibold text-foreground disabled:opacity-50";

/** What the server said, in its words where it gave some. */
function errorText(error: unknown) {
  if (error instanceof ApiError && error.detail) return error.detail;
  return "Couldn't save that. Try again.";
}

/** Links are shown as plain text links and never opened by the server. nofollow: they're the member's, not ours. */
function WorkLinks({ links }: { links: string[] }) {
  if (links.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {links.map((link) => (
        <li key={link} className="min-w-0">
          <a
            href={link}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="text-sm break-all"
          >
            {link}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Round({
  submission,
  files,
  timeZone,
}: {
  submission: Submission;
  files: Attachment[];
  timeZone: string;
}) {
  const { review } = submission;
  return (
    <li data-testid="review-round" className="flex flex-col gap-2.5 border-l-2 border-border pl-3">
      <div className="flex flex-col gap-1.5">
        <span className="flex items-center gap-1.5 text-sm">
          <Avatar name={submission.memberName} size={22} />
          <b className="font-semibold">{submission.memberName}</b>
          {submission.fromApplicant && (
            <span className="rounded-sm bg-muted px-1.5 text-xs font-semibold text-muted-foreground">
              Applicant
            </span>
          )}
          <span className="text-muted-foreground">
            handed in round {submission.round} · {formatRoundTime(submission.createdAt, timeZone)}
          </span>
        </span>
        {submission.note && (
          <Markdown source={submission.note} className="text-base leading-normal" />
        )}
        <WorkLinks links={submission.links} />
        {files.length > 0 && (
          <ul className="flex flex-col gap-1" data-testid="round-files">
            {files.map((file) => (
              <li key={file.id} className="flex">
                <FileLink file={file} />
              </li>
            ))}
          </ul>
        )}
      </div>
      {review && (
        <div className="flex flex-col gap-1.5">
          <span className="flex flex-wrap items-center gap-1.5 text-sm">
            <span
              className={cn(
                "rounded-xs px-1.5 py-0.5 text-xs font-semibold",
                review.decision === "approved" ? "bg-ok-soft text-ok" : "bg-warn-soft text-warn",
              )}
            >
              {review.decision === "approved" ? "Approved" : "Changes asked"}
            </span>
            <span className="text-muted-foreground">
              by {review.reviewerName} · {formatRoundTime(review.createdAt, timeZone)}
            </span>
          </span>
          {review.note && <Markdown source={review.note} className="text-base leading-normal" />}
        </div>
      )}
    </li>
  );
}

function SubmitForm({ task }: { task: Task }) {
  const queryClient = useQueryClient();
  const me = useMe();
  // Files this person attached to the task and hasn't handed in yet. They go with the hand-in unless unticked.
  const myFiles = task.files.filter(
    (file) => file.uploadedBy === me?.member.id && !file.submissionId,
  );
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const fileIds = myFiles.map((file) => file.id).filter((id) => !leftOut.has(id));
  const [note, setNote] = useState("");
  const [linksText, setLinksText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const open = task.checklistTotal - task.checklistDone;
  const submit = useMutation({
    mutationFn: (body: { note: string; links: string[]; fileIds: string[] }) =>
      api.post(submitTaskResponseSchema, `/api/tasks/${task.id}/submit`, body),
    onSuccess: () => {
      setNote("");
      setLinksText("");
    },
    onSettled: () => invalidateTask(queryClient, task.id),
  });

  const status = useQuery(aiStatusQuery).data;
  const mayCheck = status?.available === true && status.preReviewOwn;
  const check = useMutation({
    mutationFn: fetchPreReviewPreview,
    gcTime: 0,
  });
  const onCheck = () => {
    const links = readLinks(linksText);
    if (links.bad.length > 0) {
      setProblem(`Links must start with https://. Check: ${links.bad[0]}`);
      return;
    }
    if (!note.trim() && links.good.length === 0) {
      setProblem("Write what you did first, so there's something to check.");
      return;
    }
    setProblem(null);
    check.mutate({
      taskId: task.id,
      note: note.trim(),
      links: links.good.slice(0, MAX_SUBMISSION_LINKS),
    });
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    const links = readLinks(linksText);
    if (links.bad.length > 0) {
      setProblem(`Links must start with https://. Check: ${links.bad[0]}`);
      return;
    }
    if (links.good.length > MAX_SUBMISSION_LINKS) {
      setProblem(`Up to ${MAX_SUBMISSION_LINKS} links.`);
      return;
    }
    if (fileIds.length > MAX_SUBMISSION_FILES) {
      setProblem(`Up to ${MAX_SUBMISSION_FILES} files.`);
      return;
    }
    if (!note.trim() && links.good.length === 0 && fileIds.length === 0) {
      setProblem("Add a note, a link or a file so your reviewer knows what to look at.");
      return;
    }
    setProblem(null);
    submit.mutate({ note: note.trim(), links: links.good, fileIds });
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3" aria-label="Hand in for review">
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">What you did</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} className={field} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">Links to the work</span>
        <span id="links-help" className="text-sm text-muted-foreground">
          One per line, starting with https://
        </span>
        <textarea
          aria-describedby="links-help"
          value={linksText}
          onChange={(e) => setLinksText(e.target.value)}
          placeholder="https://"
          className={cn(field, "min-h-[72px] font-mono text-sm")}
        />
      </label>
      {myFiles.length > 0 && (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-sm font-semibold">Files to hand in</legend>
          {myFiles.map((file) => (
            <label
              key={file.id}
              className="flex min-h-11 cursor-pointer items-center gap-2.5 text-base"
            >
              <input
                type="checkbox"
                className="size-5 flex-none"
                checked={!leftOut.has(file.id)}
                onChange={(e) => {
                  const next = new Set(leftOut);
                  if (e.target.checked) next.delete(file.id);
                  else next.add(file.id);
                  setLeftOut(next);
                }}
              />
              <span className="truncate">{file.filename}</span>
            </label>
          ))}
        </fieldset>
      )}
      {open > 0 && (
        <p data-testid="checklist-warning" className="text-sm text-warn">
          {open === 1
            ? "1 checklist item is still open."
            : `${open} checklist items are still open.`}{" "}
          You can hand in anyway.
        </p>
      )}
      {(problem || submit.isError) && (
        <ErrorNote
          error={problem ? null : submit.error}
          fallback=""
          text={problem ?? errorText(submit.error)}
        />
      )}
      {check.data && (
        <section
          aria-label="Check before sending"
          className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5"
        >
          <p className="text-sm text-muted-foreground">
            AI advice on your note, the way your reviewer would see it. Links and files weren't
            opened. Nothing was sent.
          </p>
          <PreReviewBody preReview={check.data} />
        </section>
      )}
      {check.isError && (
        <ErrorNote
          error={check.error}
          fallback="Couldn't check it right now. You can hand in anyway."
        />
      )}
      <div className="flex flex-wrap gap-2.5">
        <button type="submit" disabled={submit.isPending} className={primaryButton}>
          Hand in for review
        </button>
        {mayCheck && (
          <button
            type="button"
            onClick={onCheck}
            disabled={check.isPending}
            className={quietButton}
          >
            {check.isPending ? "Checking…" : "Check before sending"}
          </button>
        )}
      </div>
    </form>
  );
}

function ReviewForm({ task }: { task: Task }) {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const answer = useMutation({
    mutationFn: (decision: "approved" | "changes_requested") =>
      api.post(reviewTaskResponseSchema, `/api/tasks/${task.id}/review`, {
        decision,
        note: note.trim(),
      }),
    onSuccess: () => setNote(""),
    onSettled: () => invalidateTask(queryClient, task.id),
  });
  const decide = (decision: "approved" | "changes_requested") => {
    if (decision === "changes_requested" && !note.trim()) {
      setProblem("Say what to change, so they know what to fix.");
      return;
    }
    setProblem(null);
    answer.mutate(decision);
  };

  return (
    <form
      onSubmit={(e) => e.preventDefault()}
      className="flex flex-col gap-3"
      aria-label="Review the work"
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-sm font-semibold">Note to {task.assigneeName ?? "the assignee"}</span>
        <textarea value={note} onChange={(e) => setNote(e.target.value)} className={field} />
      </label>
      {(problem || answer.isError) && (
        <ErrorNote
          error={problem ? null : answer.error}
          fallback=""
          text={problem ?? errorText(answer.error)}
        />
      )}
      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          disabled={answer.isPending}
          onClick={() => decide("approved")}
          className={primaryButton}
        >
          Approve
        </button>
        <button
          type="button"
          disabled={answer.isPending}
          onClick={() => decide("changes_requested")}
          className={quietButton}
        >
          Ask for changes
        </button>
      </div>
    </form>
  );
}

/** Step 1.13: hand the work in, answer it, and every round so far. Hidden on tasks nobody reviews. */
export function ReviewPanel({ task }: { task: Task }) {
  const timeZone = useTeamTimeZone();
  const { review } = task;
  const aiAvailable = useAiAvailable(review.canReview);
  if (!review.needed && review.history.length === 0) return null;
  const waiting = task.status === "submitted" && !review.canReview;
  const latestRound = review.history.at(-1)?.round ?? 0;

  return (
    <section id="review" aria-labelledby="review-title" className="flex scroll-mt-4 flex-col gap-3">
      <h2 id="review-title" className={sectionTitle}>
        Review
      </h2>
      {review.history.length > 0 && (
        <ol className="flex flex-col gap-4">
          {review.history.map((submission) => (
            <Round
              key={submission.id}
              submission={submission}
              files={task.files.filter((file) => file.submissionId === submission.id)}
              timeZone={timeZone}
            />
          ))}
        </ol>
      )}
      {waiting && (
        <p className="text-base text-muted-foreground">
          Waiting for {task.reviewerName ?? "a reviewer"} to review.
        </p>
      )}
      {review.canReview && aiAvailable && latestRound > 0 && (
        <PreReviewSection taskId={task.id} round={latestRound} />
      )}
      {review.canReview && <ReviewForm task={task} />}
      {review.canSubmit && <SubmitForm task={task} />}
      {review.history.length === 0 && !review.canSubmit && (
        <p className="text-base text-muted-foreground">
          {task.assigneeName ?? "Whoever does this"} hands it in here for{" "}
          {task.reviewerName ?? "the reviewer"} to check.
        </p>
      )}
    </section>
  );
}
