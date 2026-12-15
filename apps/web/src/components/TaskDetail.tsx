import {
  createCommentResponseSchema,
  FILE_PICKER_ACCEPT,
  formatDueIn,
  formatZonedDateTime,
  formatZonedTime,
  idResponseSchema,
  okResponseSchema,
  parseMentions,
  queryKeys,
  TASK_STATUSES,
  type TaskComment,
  type TaskDetail as Task,
  taskDetailSchema,
  type TaskPriority,
  type TaskStatus,
  zonedDay,
  can,
  canMoveStatus,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState } from "react";
import { flushSync } from "react-dom";
import {
  ArrowIcon,
  BackIcon,
  ChevronRightIcon,
  CloseIcon,
  GuideIcon,
  MoreIcon,
  PaperclipIcon,
} from "@/components/icons";
import { FileLink } from "@/components/FileLink";
import { Markdown } from "@/components/Markdown";
import { RewriteBar, RewriteResult, useRewrite } from "@/components/AiRewrite";
import { AskTask } from "@/components/AskTask";
import { TaskDecisions } from "@/components/Decisions";
import { ReviewPanel } from "@/components/ReviewPanel";
import { ListSkeleton } from "@/components/Skeleton";
import { Avatar } from "@/components/TaskBits";
import { api } from "@/lib/api";
import { pastedImages } from "@/lib/captures";
import { uploadFile, UploadError } from "@/lib/files";
import { guideProse } from "@/lib/guides";
import { actorOf, useMe, useTeamTimeZone } from "@/lib/me";
import { DUE_TEXT, dueTone, invalidateTask, STATUS_LABELS, useSetTaskStatus } from "@/lib/tasks";
import { cn } from "@/lib/utils";
import { ErrorNote } from "@/components/ErrorNote";
import { ViaClaude } from "./Via";

const STATUS_TONE: Record<TaskStatus, string> = {
  todo: "bg-muted text-secondary-foreground",
  doing: "bg-warn-soft text-warn",
  submitted: "bg-accent text-link",
  changes_requested: "bg-warn-soft text-warn",
  done: "bg-ok-soft text-ok",
};
const PRIORITY: Record<TaskPriority, { label: string; tone: string }> = {
  low: { label: "Low", tone: "bg-muted text-secondary-foreground" },
  normal: { label: "Normal", tone: "bg-accent text-link" },
  high: { label: "High", tone: "bg-danger-soft text-danger" },
};
const row = "flex min-h-9 items-center";
const rowLabel = "w-[110px] flex-none text-muted-foreground";
const pill = "rounded-xs px-2 py-0.5 text-sm font-semibold";
const sectionTitle = "text-md font-semibold";

export const taskQuery = (id: string) => ({
  queryKey: queryKeys.task(id),
  queryFn: () => api.get(taskDetailSchema, `/api/tasks/${id}`),
});

function Checklist({ task }: { task: Task }) {
  const queryClient = useQueryClient();
  const key = queryKeys.task(task.id);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");

  const tick = useMutation({
    mutationFn: ({ id, done }: { id: string; done: boolean }) =>
      api.patch(okResponseSchema, `/api/tasks/${task.id}/checklist/${id}`, { done }),
    // Tick straight away. If the save fails, the refetch puts the real value back.
    onMutate: async ({ id, done }) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<Task>(key, (current) => {
        if (!current) return current;
        const checklist = current.checklist.map((i) => (i.id === id ? { ...i, done } : i));
        return { ...current, checklist, checklistDone: checklist.filter((i) => i.done).length };
      });
    },
    onSettled: () => invalidateTask(queryClient, task.id),
  });
  const add = useMutation({
    mutationFn: () => api.post(idResponseSchema, `/api/tasks/${task.id}/checklist`, { label }),
    onSuccess: () => setLabel(""),
    onSettled: () => invalidateTask(queryClient, task.id),
  });
  const remove = useMutation({
    mutationFn: (id: string) =>
      api.delete(okResponseSchema, `/api/tasks/${task.id}/checklist/${id}`),
    onSettled: () => invalidateTask(queryClient, task.id),
  });

  const total = task.checklist.length;
  const done = task.checklist.filter((i) => i.done).length;
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);
  const failed = tick.isError || add.isError || remove.isError;

  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between">
        <h2 className={sectionTitle}>Checklist</h2>
        <span className="text-sm text-muted-foreground">
          {done} of {total}
        </span>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label="Checklist progress"
        className="h-1.5 overflow-hidden rounded-[3px] bg-muted"
      >
        <div className="h-1.5 rounded-[3px] bg-ok" style={{ width: `${percent}%` }} />
      </div>
      <div className="flex flex-col">
        {task.checklist.map((item) => (
          <div key={item.id} className="flex items-center gap-1">
            <label
              className={cn(
                "flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-base",
                task.can.work && "cursor-pointer",
                item.done && "text-muted-foreground line-through",
              )}
            >
              <input
                type="checkbox"
                checked={item.done}
                disabled={!task.can.work}
                onChange={(e) => tick.mutate({ id: item.id, done: e.target.checked })}
                className="size-[18px] flex-none accent-ok"
              />
              {item.label}
            </label>
            {task.can.edit && (
              <button
                type="button"
                aria-label={`Remove ${item.label}`}
                onClick={() => remove.mutate(item.id)}
                className="flex size-11 flex-none cursor-pointer items-center justify-center text-muted-foreground"
              >
                <CloseIcon size={14} />
              </button>
            )}
          </div>
        ))}
      </div>
      {task.can.edit &&
        (adding ? (
          <form
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              if (label.trim()) add.mutate();
            }}
            className="flex gap-2"
          >
            <label className="min-w-0 flex-1">
              <span className="sr-only">New checklist item</span>
              <input
                autoFocus
                maxLength={200}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="h-11 w-full rounded-md border border-border bg-background px-3 text-base text-foreground"
              />
            </label>
            <button
              type="submit"
              disabled={!label.trim() || add.isPending}
              className="min-h-11 cursor-pointer rounded-md bg-button hover:bg-button-hover px-3.5 text-base font-semibold text-button-foreground disabled:opacity-50"
            >
              Add
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="min-h-11 cursor-pointer self-start px-1 text-base text-muted-foreground"
          >
            + Add item
          </button>
        ))}
      {failed && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t save that. Try again.
        </p>
      )}
    </section>
  );
}

function commentTime(ms: number, now: number, timeZone: string) {
  return zonedDay(ms, timeZone) === zonedDay(now, timeZone)
    ? formatZonedTime(ms, timeZone)
    : formatZonedDateTime(ms, timeZone);
}

/** Markdown with saved mentions picked out. The shared renderer makes it, so a comment can't become markup. */
/** Laptops show a task's guides open; phones start them folded, so the checklist stays near the top. */
const GUIDES_OPEN_FROM = "(min-width: 768px)";

/**
 * Step 1.12: the guides resolved for this task (picked ones, else its project's, else the nearest project above).
 * Hidden when there are none.
 */
function GuideBlock({ guides }: { guides: Task["guides"] }) {
  const [open] = useState(() => matchMedia(GUIDES_OPEN_FROM).matches);
  if (guides.length === 0) return null;
  return (
    <section aria-labelledby="task-guides" className="flex flex-col gap-2">
      <h2 id="task-guides" className={sectionTitle}>
        {guides.length === 1 ? "Guide" : "Guides"}
      </h2>
      {guides.map((guide) => (
        <details
          key={guide.id}
          data-testid="task-guide"
          open={open}
          className="group rounded-md border border-border bg-card"
        >
          <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2.5 px-3.5 py-2.5 [&::-webkit-details-marker]:hidden">
            <span className="text-link">
              <GuideIcon size={18} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="text-base font-semibold break-words">{guide.title}</span>
              {guide.source === "inherited" && guide.fromProjectName && (
                <span className="text-xs text-muted-foreground">from {guide.fromProjectName}</span>
              )}
            </span>
            <span className="text-muted-foreground transition-transform group-open:rotate-90">
              <ChevronRightIcon size={18} />
            </span>
          </summary>
          <div className="border-t border-muted px-3.5 py-3">
            <Markdown source={guide.body} className={guideProse} />
          </div>
        </details>
      ))}
    </section>
  );
}

function CommentBody({ comment }: { comment: TaskComment }) {
  return (
    <Markdown
      source={comment.body}
      className="text-base leading-normal"
      renderText={(text) =>
        parseMentions(text, comment.mentions).map((segment, index) =>
          segment.memberId ? (
            <span
              key={index}
              data-testid="mention"
              className="rounded-[3px] bg-accent px-[3px] font-semibold text-link"
            >
              {segment.text}
            </span>
          ) : (
            <span key={index}>{segment.text}</span>
          ),
        )
      }
    />
  );
}

/** The `@text` being typed just before the caret, if any. */
function mentionAt(text: string, caret: number) {
  const match = /(?:^|\s)@([^@\n]{0,40})$/.exec(text.slice(0, caret));
  return match ? { query: match[1] ?? "", start: caret - (match[1]?.length ?? 0) - 1 } : null;
}

function CommentBox({ task, upload }: { task: Task; upload: ReturnType<typeof useUpload> }) {
  const queryClient = useQueryClient();
  const me = useMe();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);

  const send = useMutation({
    mutationFn: () =>
      api.post(createCommentResponseSchema, `/api/tasks/${task.id}/comments`, { body: text }),
    onSuccess: () => {
      setText("");
      setCaret(0);
    },
    onSettled: () => invalidateTask(queryClient, task.id),
  });

  const active = mentionAt(text, caret);
  const query = active?.query.toLowerCase() ?? "";
  const matches = active
    ? task.people
        .filter((p) => p.id !== me?.member.id && p.name.toLowerCase().includes(query))
        .slice(0, 5)
    : [];

  const pick = (name: string) => {
    if (!active) return;
    const inserted = `@${name} `;
    const next = text.slice(0, active.start) + inserted + text.slice(caret);
    const position = active.start + inserted.length;
    // Render now, so the caret is in place before the next key press. A later frame would move it mid-word.
    flushSync(() => {
      setText(next);
      setCaret(position);
    });
    input.current?.focus();
    input.current?.setSelectionRange(position, position);
  };

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (matches[0] && active) {
          pick(matches[0].name);
        } else if (text.trim()) {
          send.mutate();
        }
      }}
      className="relative border-t border-border bg-card px-4 pt-2.5 pb-[calc(18px+env(safe-area-inset-bottom))]"
    >
      {matches.length > 0 && (
        <div
          aria-label="People you can mention"
          className="absolute bottom-full left-4 mb-1 flex w-[220px] flex-col rounded-md border border-border bg-card p-1 shadow-[0_1px_2px_rgba(15,15,15,0.08),0_6px_16px_rgba(15,15,15,0.10)]"
        >
          {matches.map((person, index) => (
            <button
              key={person.id}
              type="button"
              onClick={() => pick(person.name)}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-2.5 text-left text-base text-foreground hover:bg-muted",
                index === 0 && "bg-muted",
              )}
            >
              <Avatar name={person.name} size={22} />
              {person.name}
            </button>
          ))}
        </div>
      )}
      {send.isError && (
        <ErrorNote
          error={send.error}
          fallback="That comment didn't send. Try again."
          className="mb-2"
        />
      )}
      <div className="focus-box flex min-h-[46px] items-center gap-2 rounded-md border border-border bg-background pr-1.5 pl-3">
        <label className="min-w-0 flex-1">
          <span className="sr-only">Write a comment</span>
          <input
            ref={input}
            value={text}
            maxLength={5000}
            placeholder="Write a comment"
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
            onPaste={(e) => {
              // Step 3.09: a pasted screenshot attaches to the task, like the paperclip.
              const images = pastedImages(Array.from(e.clipboardData.items));
              if (images.length === 0) return;
              e.preventDefault();
              for (const image of images) upload.mutate(image);
            }}
            className="h-11 w-full bg-transparent text-md text-foreground outline-none"
          />
        </label>
        <label className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-sm text-muted-foreground">
          <PaperclipIcon size={18} />
          <FilePicker label="Attach file to this task" onPick={(file) => upload.mutate(file)} />
        </label>
        <button
          type="submit"
          aria-label="Send comment"
          disabled={send.isPending || !text.trim()}
          className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-sm bg-button hover:bg-button-hover text-button-foreground disabled:opacity-50"
        >
          <ArrowIcon size={16} />
        </button>
      </div>
    </form>
  );
}

function MoreMenu({ task }: { task: Task }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const archive = useMutation({
    mutationFn: () => api.post(okResponseSchema, `/api/tasks/${task.id}/archive`),
    onSuccess: async () => {
      await invalidateTask(queryClient);
      queryClient.removeQueries({ queryKey: queryKeys.task(task.id) });
      await navigate({ to: "/tasks" });
    },
  });
  const item =
    "flex min-h-11 w-full cursor-pointer items-center rounded-sm px-2.5 text-left text-base no-underline hover:bg-muted";

  return (
    <div className="relative">
      <button
        type="button"
        aria-label="More options"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex size-11 cursor-pointer items-center justify-center rounded-md text-muted-foreground"
      >
        <MoreIcon size={20} />
      </button>
      {open && (
        <div className="absolute top-full right-0 z-10 flex w-[160px] flex-col rounded-md border border-border bg-card p-1 shadow-[0_1px_2px_rgba(15,15,15,0.08),0_6px_16px_rgba(15,15,15,0.10)]">
          <Link
            to="/tasks/$id/edit"
            params={{ id: task.id }}
            className={cn(item, "text-foreground hover:text-foreground")}
          >
            Edit
          </Link>
          <button
            type="button"
            className={cn(item, "text-danger")}
            onClick={() => {
              if (window.confirm(`Archive "${task.title}"? It leaves every list.`)) {
                archive.mutate();
              }
            }}
          >
            Archive
          </button>
        </div>
      )}
      {archive.isError && (
        <ErrorNote
          error={archive.error}
          fallback="Couldn't archive that. Try again."
          className="absolute right-0 w-[200px]"
        />
      )}
    </div>
  );
}

function Properties({ task, now, timeZone }: { task: Task; now: number; timeZone: string }) {
  const setStatus = useSetTaskStatus();
  const actor = actorOf(useMe());
  // The same rule the server uses (step 1.13): only the moves this member may make are offered.
  const who = {
    works: task.can.work,
    reviews: actor !== null && can(actor, "review_submission", task),
    needsReview: task.reviewerId !== null,
  };
  const choices = TASK_STATUSES.filter(
    (status) => status === task.status || canMoveStatus(task.status, status, who),
  );
  const canChange = choices.length > 1;
  return (
    <div className="flex flex-col text-base">
      <div className={cn(row, canChange && "min-h-11")}>
        <span className={rowLabel}>Status</span>
        {canChange ? (
          <select
            aria-label="Status"
            value={task.status}
            onChange={(e) =>
              setStatus.mutate({
                id: task.id,
                status: TASK_STATUSES.find((s) => s === e.target.value) ?? task.status,
              })
            }
            className={cn(pill, "min-h-11 cursor-pointer", STATUS_TONE[task.status])}
          >
            {choices.map((status) => (
              <option key={status} value={status}>
                {STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        ) : (
          <span className={cn(pill, STATUS_TONE[task.status])}>{STATUS_LABELS[task.status]}</span>
        )}
      </div>
      <div className={row}>
        <span className={rowLabel}>Assignee</span>
        {task.assigneeName ? (
          <span className="inline-flex items-center gap-1.5">
            <Avatar name={task.assigneeName} size={22} />
            {task.assigneeName}
          </span>
        ) : (
          <span className="text-muted-foreground">Nobody yet</span>
        )}
      </div>
      <div className={row}>
        <span className={rowLabel}>Reviewer</span>
        {task.reviewerName ? (
          <span className="inline-flex items-center gap-1.5">
            <Avatar name={task.reviewerName} size={22} />
            {task.reviewerName}
          </span>
        ) : (
          <span className="text-muted-foreground">Nobody yet</span>
        )}
      </div>
      <div className={row}>
        <span className={rowLabel}>Due</span>
        {task.dueAt ? (
          <span className={cn("font-semibold", DUE_TEXT[dueTone(task, now, timeZone)])}>
            {formatDueIn(task.dueAt, now, timeZone)}
          </span>
        ) : (
          <span className="text-muted-foreground">No deadline</span>
        )}
      </div>
      {task.promptTitle && (
        <div className={row}>
          <span className={rowLabel}>Prompt</span>
          {task.promptId ? (
            <Link
              to="/prompts/$id/fill"
              params={{ id: task.promptId }}
              search={task.promptVersion ? { version: task.promptVersion } : {}}
              className="flex min-h-11 items-center font-medium no-underline"
            >
              {task.promptTitle}
              {task.promptVersion ? ` · v${task.promptVersion}` : ""}
            </Link>
          ) : (
            task.promptTitle
          )}
        </div>
      )}
      {task.skills.length > 0 && (
        <div className={row}>
          <span className={rowLabel}>Skills</span>
          <span data-testid="task-skills" className="flex flex-wrap justify-end gap-1.5">
            {task.skills.map((skill) => (
              <span
                key={skill.id}
                className="rounded-full bg-accent px-2 py-0.5 text-xs font-semibold text-link"
              >
                {skill.name}
              </span>
            ))}
          </span>
        </div>
      )}
      <div className={row}>
        <span className={rowLabel}>Priority</span>
        <span className={cn(pill, PRIORITY[task.priority].tone)}>
          {PRIORITY[task.priority].label}
        </span>
      </div>
      {setStatus.isError && (
        <ErrorNote error={setStatus.error} fallback="Couldn't save that. Try again." />
      )}
    </div>
  );
}

/** Hidden until it's tapped: the label or button around it is what people see. */
function FilePicker({ onPick, label }: { onPick: (file: File) => void; label: string }) {
  return (
    <input
      aria-label={label}
      type="file"
      accept={FILE_PICKER_ACCEPT}
      className="sr-only"
      onChange={(e) => {
        const file = e.target.files?.[0];
        // Cleared so the same file can be chosen again after a failure.
        e.target.value = "";
        if (file) onPick(file);
      }}
    />
  );
}

function useUpload(taskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => uploadFile(taskId, file),
    onSuccess: () => invalidateTask(queryClient, taskId),
  });
}

function FilesBlock({
  task,
  upload,
  now,
}: {
  task: Task;
  upload: ReturnType<typeof useUpload>;
  now: number;
}) {
  const me = useMe();
  const timeZone = useTeamTimeZone();
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(okResponseSchema, `/api/files/${id}`),
    onSettled: () => invalidateTask(queryClient, task.id),
  });

  return (
    <section className="flex flex-col gap-2.5">
      <h2 className={sectionTitle}>Files</h2>
      <div className="flex flex-col gap-2">
        {task.files.map((file) => {
          const mine = file.uploadedBy === me?.member.id;
          // The server decides too: the uploader until it's handed in for review, or anyone who may edit the task.
          const canDelete = task.can.edit || (mine && !file.submissionId);
          return (
            <div
              key={file.id}
              data-testid="file"
              className="flex items-center gap-2.5 rounded-md border border-border px-3 py-2.5"
            >
              <FileLink
                file={file}
                detail={
                  <>
                    {mine ? "You" : file.uploadedByName} ·{" "}
                    {commentTime(file.createdAt, now, timeZone)}
                    {file.submissionId && " · Handed in"}
                  </>
                }
              />
              {canDelete && (
                <button
                  type="button"
                  aria-label={`Delete ${file.filename}`}
                  onClick={() => {
                    if (window.confirm(`Delete ${file.filename}?`)) remove.mutate(file.id);
                  }}
                  className="flex size-11 flex-none cursor-pointer items-center justify-center text-muted-foreground"
                >
                  <CloseIcon size={14} />
                </button>
              )}
            </div>
          );
        })}
        <label
          className={cn(
            "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-dashed border-control text-base text-muted-foreground",
            upload.isPending && "opacity-50",
          )}
        >
          {upload.isPending ? "Uploading…" : "+ Attach a file"}
          <FilePicker label="Attach a file" onPick={(file) => upload.mutate(file)} />
        </label>
      </div>
      {upload.isError && (
        <p role="alert" className="text-sm text-danger">
          {upload.error instanceof UploadError
            ? upload.error.message
            : "That didn't upload. Try again."}
        </p>
      )}
      {remove.isError && (
        <ErrorNote error={remove.error} fallback="Couldn't delete that. Try again." />
      )}
    </section>
  );
}

export function TaskDetail({ id }: { id: string }) {
  const me = useMe();
  const query = useQuery(taskQuery(id));
  const upload = useUpload(id);
  const timeZone = useTeamTimeZone();
  const task = query.data;
  const now = query.dataUpdatedAt;
  const actor = actorOf(me);
  // Step 4.03: the AI rewrite stands in for the details and "what done looks like" while it's shown.
  const rewrite = useRewrite({ kind: "task", id });
  const rewritten = rewrite.shown !== null;
  // Step 3.04: who may record a decision here may turn any comment into one.
  const recordsDecisions =
    task !== undefined &&
    actor !== null &&
    can(actor, "record_decision", { projectId: task.projectId });

  return (
    <div className="mx-auto flex h-full w-full max-w-2xl flex-col bg-card md:border-x md:border-border">
      <header className="flex items-center justify-between px-3 pt-3 pb-1">
        <Link
          to="/tasks"
          className="flex min-h-11 items-center gap-1 px-2 text-md font-semibold no-underline"
        >
          <BackIcon size={20} />
          Tasks
        </Link>
        {task?.can.edit && <MoreMenu task={task} />}
      </header>

      {query.isPending && <ListSkeleton className="px-5 pt-2" rows={4} />}
      {query.isError && (
        <ErrorNote
          error={query.error}
          fallback="We couldn't find that task. It may have been archived, or you may not have access."
          className="px-5 text-base"
        />
      )}

      {task && (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-[18px] overflow-y-auto px-5 pt-1 pb-4">
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
                <span
                  data-testid="task-key"
                  className="rounded-xs bg-muted px-1.5 font-mono text-xs font-semibold text-secondary-foreground"
                >
                  {task.key}
                </span>
                <span>{task.projectPath.join(" › ")}</span>
                {task.via && <span>Created by {task.createdByName}</span>}
                <ViaClaude via={task.via} />
              </div>
              <h1 className="text-[24px] leading-tight font-bold tracking-[-0.01em]">
                {task.title}
              </h1>
              {task.details && !rewritten && (
                <Markdown source={task.details} className="mt-1 text-base leading-normal" />
              )}
            </div>

            <RewriteBar rewrite={rewrite} />
            <RewriteResult rewrite={rewrite} />

            <Properties task={task} now={now} timeZone={timeZone} />

            {task.doneExample && !rewritten && (
              <section aria-labelledby="done-example" className="flex flex-col gap-2">
                <h2 id="done-example" className={sectionTitle}>
                  What done looks like
                </h2>
                <Markdown
                  source={task.doneExample}
                  className="rounded-md border border-border bg-background px-3.5 py-3 text-base leading-normal"
                />
              </section>
            )}

            <GuideBlock guides={task.guides} />

            <AskTask taskId={task.id} />

            <ReviewPanel task={task} />

            <Checklist task={task} />

            <FilesBlock task={task} upload={upload} now={now} />

            <TaskDecisions taskId={task.id} projectId={task.projectId} />

            <section className="flex flex-col gap-3">
              <h2 className={sectionTitle}>Comments</h2>
              {task.comments.length === 0 && (
                <p className="text-base text-muted-foreground">No comments yet.</p>
              )}
              {task.comments.map((comment) => (
                <div key={comment.id} data-testid="comment" className="flex gap-2.5">
                  <Avatar
                    name={comment.authorName}
                    size={28}
                    className={
                      comment.authorId === me?.member.id ? "bg-muted text-foreground" : undefined
                    }
                  />
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm">
                      <b className="font-semibold">
                        {comment.authorId === me?.member.id ? "You" : comment.authorName}
                      </b>{" "}
                      {comment.via && (
                        <>
                          <ViaClaude via={comment.via} />{" "}
                        </>
                      )}
                      <span className="text-muted-foreground">
                        {commentTime(comment.createdAt, now, timeZone)}
                      </span>
                    </span>
                    <CommentBody comment={comment} />
                    {recordsDecisions && (
                      <Link
                        to="/decisions/new"
                        search={{ taskId: task.id, commentId: comment.id }}
                        className="flex min-h-11 items-center self-start text-sm font-semibold text-link"
                        aria-label={`Mark as decision: ${comment.authorId === me?.member.id ? "your" : `${comment.authorName}’s`} comment`}
                      >
                        Mark as decision
                      </Link>
                    )}
                  </div>
                </div>
              ))}
            </section>
          </div>
          {task.can.comment && <CommentBox task={task} upload={upload} />}
        </>
      )}
    </div>
  );
}
