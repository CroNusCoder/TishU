import {
  ASK_QUESTION_MAX,
  can,
  createCommentResponseSchema,
  formatZonedDateTime,
  queryKeys,
  type TaskQuestion,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { api } from "@/lib/api";
import {
  askCommentText,
  askTask,
  fetchGuideGaps,
  fetchTaskQuestions,
  useAiAvailable,
} from "@/lib/ai";
import { actorOf, useMe } from "@/lib/me";
import { invalidateTask } from "@/lib/tasks";
import { cn } from "@/lib/utils";

// Step 4.06: no design file. Built from the tokens and the comment box; screenshots wait for the owner.
// Answers come only from the task and its guides. When they don't say, the person is offered the reviewer instead.

const sectionTitle = "text-md font-semibold";

function Answer({
  item,
  taskId,
  askWho,
  mine,
}: {
  item: TaskQuestion;
  taskId: string;
  askWho: { id: string; name: string } | null;
  mine: boolean;
}) {
  const queryClient = useQueryClient();
  const post = useMutation({
    mutationFn: (name: string) =>
      api.post(createCommentResponseSchema, `/api/tasks/${taskId}/comments`, {
        body: askCommentText(name, item.question),
      }),
    onSettled: () => invalidateTask(queryClient, taskId),
  });
  return (
    <li data-testid="task-question" className="flex flex-col gap-1.5">
      <p className="text-sm text-muted-foreground">
        <b className="font-semibold text-foreground">{mine ? "You" : item.memberName}</b> asked
      </p>
      <p className="text-base break-words">{item.question}</p>
      {item.answeredFrom === "not_found" ? (
        <div className="flex flex-col gap-2 rounded-md bg-muted px-3 py-2.5">
          <p className="text-base">The task and its guides don&apos;t answer this.</p>
          {mine && askWho && !post.isSuccess && (
            <button
              type="button"
              disabled={post.isPending}
              onClick={() => post.mutate(askWho.name)}
              className="min-h-11 cursor-pointer self-start rounded-md bg-button px-3.5 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:opacity-50"
            >
              Ask {askWho.name}
            </button>
          )}
          {post.isSuccess && askWho && (
            <p className="text-sm text-muted-foreground">Posted as a comment for {askWho.name}.</p>
          )}
          {post.isError && (
            <ErrorNote error={post.error} fallback="That comment didn't send. Try again." />
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-1.5 rounded-md border border-border bg-background px-3 py-2.5">
          <p className="text-base break-words whitespace-pre-line">{item.answer}</p>
          {item.quote && (
            <figure className="flex flex-col gap-0.5">
              <q className="border-l-2 border-border pl-2.5 text-sm text-muted-foreground">
                {item.quote}
              </q>
              <figcaption className="text-xs text-muted-foreground">
                From {item.guideTitle ? `the guide "${item.guideTitle}"` : "the task"}
              </figcaption>
            </figure>
          )}
        </div>
      )}
    </li>
  );
}

/** Ask on a task: the box for anyone who may use AI, and the questions already asked, for anyone who sees the task. */
export function AskTask({ taskId }: { taskId: string }) {
  const queryClient = useQueryClient();
  const me = useMe();
  const available = useAiAvailable();
  const [question, setQuestion] = useState("");
  const list = useQuery({
    queryKey: queryKeys.taskQuestions(taskId),
    queryFn: () => fetchTaskQuestions(taskId),
    retry: false,
  });
  const send = useMutation({
    mutationFn: (text: string) => askTask(taskId, text),
    onSuccess: () => setQuestion(""),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.taskQuestions(taskId) }),
  });
  const questions = list.data?.questions ?? [];
  if (!available && questions.length === 0) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = question.trim();
    if (text) send.mutate(text);
  };

  return (
    <section aria-labelledby="ask-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="ask-title" className={sectionTitle}>
          Questions
        </h2>
        <span className="rounded-xs bg-muted px-1.5 py-0.5 text-xs font-semibold text-muted-foreground">
          AI
        </span>
      </div>
      {available && (
        <form onSubmit={submit} className="flex flex-col gap-1.5">
          <p className="text-sm text-muted-foreground">
            Answers come only from this task and its guides. When they don&apos;t say, you can ask a
            person.
          </p>
          <div className="focus-box flex min-h-[46px] items-center gap-2 rounded-md border border-border bg-background pr-1.5 pl-3">
            <label className="min-w-0 flex-1">
              <span className="sr-only">Ask about this task</span>
              <input
                value={question}
                maxLength={ASK_QUESTION_MAX}
                placeholder="Ask about this task"
                onChange={(e) => setQuestion(e.target.value)}
                className="h-11 w-full bg-transparent text-md text-foreground outline-none"
              />
            </label>
            <button
              type="submit"
              disabled={send.isPending || !question.trim()}
              className="min-h-11 flex-none cursor-pointer rounded-sm bg-button px-3.5 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:opacity-50"
            >
              {send.isPending ? "Asking…" : "Ask"}
            </button>
          </div>
          {send.isError && (
            <ErrorNote error={send.error} fallback="That question didn't go through. Try again." />
          )}
        </form>
      )}
      {list.isError && (
        <ErrorNote error={list.error} fallback="Past questions aren't available right now." />
      )}
      {questions.length > 0 && (
        <ul className="flex flex-col gap-4" aria-label="Questions asked">
          {questions.map((item) => (
            <Answer
              key={item.id}
              item={item}
              taskId={taskId}
              askWho={list.data?.askWho ?? null}
              mine={item.memberId === me?.member.id}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Step 4.06: on a guide, the questions it couldn't answer, for owners, admins and leads, so the guide can be fixed.
 * Only questions on tasks they can see.
 */
export function GuideGaps({ guideId, timeZone }: { guideId: string; timeZone: string }) {
  const actor = actorOf(useMe());
  const allowed = actor !== null && can(actor, "see_guide_gaps");
  const query = useQuery({
    queryKey: queryKeys.guideGaps(guideId),
    queryFn: () => fetchGuideGaps(guideId),
    enabled: allowed,
    retry: false,
  });
  if (!allowed || !query.data || query.data.length === 0) return null;
  return (
    <section className="mt-1 flex flex-col gap-2.5" aria-labelledby="guide-gaps">
      <h2 id="guide-gaps" className="text-sm font-semibold text-muted-foreground">
        Questions with no answer
      </h2>
      <p className="text-sm text-muted-foreground">
        People asked these on tasks that use this guide, and the guide didn&apos;t say.
      </p>
      <ul className="flex flex-col rounded-lg border border-border bg-card">
        {query.data.map((gap, index) => (
          <li
            key={gap.id}
            data-testid="guide-gap"
            className={cn(
              "flex flex-col gap-0.5 px-3.5 py-3",
              index > 0 && "border-t border-muted",
            )}
          >
            <span className="text-base break-words">{gap.question}</span>
            <span className="text-xs text-muted-foreground">
              {gap.memberName} on{" "}
              <Link to="/tasks/$id" params={{ id: gap.taskId }} className="text-link">
                {gap.taskTitle}
              </Link>
              , {formatZonedDateTime(gap.at, timeZone)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
