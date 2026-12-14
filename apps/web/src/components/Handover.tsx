import {
  ApiError,
  formatZonedWeekdayDay,
  type HandOverRequest,
  handOverResponseSchema,
  type HandoverPerson,
  type HandoverPlanResponse,
  handoverPlanResponseSchema,
  type HandoverTask,
  type HandoverWork,
  handoverWorkSchema,
  MAX_HANDOVER_NOTE,
  peopleForAll,
  queryKeys,
  wrapUpResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { BackIcon } from "@/components/icons";
import { Markdown } from "@/components/Markdown";
import { ListSkeleton } from "@/components/Skeleton";
import { api } from "@/lib/api";
import { useTeamTimeZone } from "@/lib/me";
import { cn } from "@/lib/utils";

// Step 2.12: the Wrap up card, the handover note, and the wizard that hands work on when someone leaves.

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";
const sectionTitle = "text-sm font-semibold text-muted-foreground";
const field =
  "min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-button px-4 text-md font-semibold text-button-foreground no-underline hover:bg-button-hover hover:text-button-foreground disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground no-underline hover:text-foreground disabled:cursor-default disabled:opacity-60";
const danger =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-danger bg-danger-soft px-4 text-md font-semibold text-danger disabled:cursor-default disabled:opacity-60";

const errorText = (error: unknown, fallback = "That didn't work. Try again.") =>
  error instanceof ApiError && error.message ? error.message : fallback;

export const wrapUpQuery = {
  queryKey: queryKeys.wrapUp,
  queryFn: () => api.get(wrapUpResponseSchema, "/api/handover/wrap-up"),
};

const handoverQuery = (memberId: string) => ({
  queryKey: queryKeys.handover(memberId),
  queryFn: () => api.get(handoverWorkSchema, `/api/handover/${memberId}`),
});

const handoverPlanQuery = (memberId: string) => ({
  queryKey: queryKeys.handoverPlan(memberId),
  queryFn: () => api.get(handoverPlanResponseSchema, `/api/members/${memberId}/handover`),
});

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function heldSummary(work: HandoverWork) {
  const parts = [
    plural(work.openTasks.length, "open task", "open tasks"),
    plural(work.waitingReview.length, "hand-in to review", "hand-ins to review"),
    plural(work.branches.length, "branch", "branches"),
  ];
  return parts.join(" · ");
}

function TaskLine({ task }: { task: HandoverTask }) {
  return (
    <li className="flex min-h-11 items-center justify-between gap-3 border-t border-muted py-2 first:border-t-0">
      <Link
        to="/tasks/$id"
        params={{ id: task.id }}
        className="min-w-0 truncate text-base font-semibold text-foreground no-underline hover:underline"
      >
        {task.title}
      </Link>
      <span className="flex-none text-xs text-muted-foreground">{task.projectName}</span>
    </li>
  );
}

/** What they still hold, in three short lists. */
function HeldWork({ work, limit }: { work: HandoverWork; limit?: number }) {
  const lists = [
    { title: "Open tasks", tasks: work.openTasks },
    { title: "Waiting for their review", tasks: work.waitingReview },
  ];
  return (
    <div className="flex flex-col gap-3">
      {lists.map(
        (list) =>
          list.tasks.length > 0 && (
            <div key={list.title} className="flex flex-col gap-1">
              <h3 className={sectionTitle}>{list.title}</h3>
              <ul className="flex flex-col">
                {list.tasks.slice(0, limit).map((task) => (
                  <TaskLine key={task.id} task={task} />
                ))}
              </ul>
              {limit !== undefined && list.tasks.length > limit && (
                <p className="text-xs text-muted-foreground">
                  and {plural(list.tasks.length - limit, "more", "more")}
                </p>
              )}
            </div>
          ),
      )}
      {work.branches.length > 0 && (
        <div className="flex flex-col gap-1">
          <h3 className={sectionTitle}>Branches they own</h3>
          <p className="text-base">{work.branches.map((b) => b.name).join(", ")}</p>
        </div>
      )}
    </div>
  );
}

/** Step 2.12: on Home in the last 7 days, for the person leaving and their lead. */
export function WrapUpCards() {
  const timeZone = useTeamTimeZone();
  const wrapUp = useQuery(wrapUpQuery);
  if (!wrapUp.data || wrapUp.data.cards.length === 0) return null;
  return (
    <>
      {wrapUp.data.cards.map((work) => {
        const day = work.member.endsOn ? formatZonedWeekdayDay(work.member.endsOn, timeZone) : "";
        return (
          <section
            key={work.member.id}
            data-testid="wrap-up"
            className={cn(card, "border-warn bg-warn-soft")}
          >
            <div className="flex flex-col gap-0.5">
              <h2 className="text-md font-bold">
                {work.isYou ? "Wrap up before you leave" : `${work.member.name} is leaving`}
              </h2>
              <p className="text-sm text-secondary-foreground">
                {work.isYou ? `Your last day is ${day}.` : `Their last day is ${day}.`}{" "}
                {heldSummary(work)}.
              </p>
            </div>
            <HeldWork work={work} limit={3} />
            <p className="text-sm text-secondary-foreground">
              {work.note
                ? "A handover note is written."
                : work.isYou
                  ? "Write a handover note: where things are, what's half done, who to ask."
                  : "No handover note yet."}
            </p>
            <Link
              to="/handover/$id"
              params={{ id: work.member.id }}
              className={cn(secondary, "self-start")}
            >
              {work.canEditNote
                ? work.note
                  ? "Edit handover note"
                  : "Write handover note"
                : "Read handover"}
            </Link>
          </section>
        );
      })}
    </>
  );
}

function NoteEditor({ work, onSaved }: { work: HandoverWork; onSaved: () => void }) {
  const queryClient = useQueryClient();
  const [md, setMd] = useState(work.note?.md ?? "");
  const save = useMutation({
    mutationFn: () => api.put(handoverWorkSchema, `/api/handover/${work.member.id}/note`, { md }),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKeys.handover(work.member.id), saved);
      void queryClient.invalidateQueries({ queryKey: queryKeys.wrapUp });
      onSaved();
    },
  });
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label htmlFor="handover-note" className={sectionTitle}>
        Handover note
      </label>
      <textarea
        id="handover-note"
        value={md}
        onChange={(e) => setMd(e.target.value)}
        maxLength={MAX_HANDOVER_NOTE}
        rows={10}
        placeholder="Where things are, what's half done, who to ask. Markdown works."
        className={cn(field, "py-2 leading-normal")}
      />
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">
          {md.length} / {MAX_HANDOVER_NOTE}
        </span>
        <button type="submit" disabled={save.isPending} className={primary}>
          {save.isPending ? "Saving…" : "Save note"}
        </button>
      </div>
      {save.isError && (
        <p role="alert" className="text-sm text-danger">
          {errorText(save.error, "Couldn't save the note. Try again.")}
        </p>
      )}
    </form>
  );
}

/** /handover/$id: what someone holds and their note. Theirs to write; owners, admins and their leads read it. */
export function HandoverView({ memberId }: { memberId: string }) {
  const timeZone = useTeamTimeZone();
  const work = useQuery(handoverQuery(memberId));
  const [editing, setEditing] = useState(false);
  const data = work.data;
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 pt-6 pb-10 md:px-8 md:pt-7">
      <Link
        to="/"
        className="flex min-h-11 items-center gap-1 self-start text-sm font-semibold text-link no-underline"
      >
        <BackIcon size={18} /> Home
      </Link>
      {work.isPending && <ListSkeleton />}
      {work.isError && (
        <p role="alert" className="text-sm text-danger">
          {work.error instanceof ApiError && work.error.status === 404
            ? "There's no handover here for you."
            : "Couldn't load the handover. Reload to try again."}
        </p>
      )}
      {data && (
        <>
          <div className="flex flex-col gap-0.5">
            <h1 className="text-title font-bold tracking-[-0.02em]">
              {data.member.name}&apos;s handover
            </h1>
            <p className="text-base text-muted-foreground">
              {data.member.endsOn
                ? `Last day ${formatZonedWeekdayDay(data.member.endsOn, timeZone)} · `
                : ""}
              {heldSummary(data)}
            </p>
          </div>
          <section className={card}>
            {editing || (data.canEditNote && !data.note) ? (
              <NoteEditor work={data} onSaved={() => setEditing(false)} />
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <h2 className={sectionTitle}>Handover note</h2>
                  {data.canEditNote && (
                    <button type="button" onClick={() => setEditing(true)} className={secondary}>
                      Edit
                    </button>
                  )}
                </div>
                {data.note ? (
                  <Markdown source={data.note.md} />
                ) : (
                  <p className="text-base text-muted-foreground">No note yet.</p>
                )}
              </>
            )}
          </section>
          <section className={card}>
            <h2 className={sectionTitle}>Still with them</h2>
            {data.openTasks.length + data.waitingReview.length + data.branches.length === 0 ? (
              <p className="text-base text-muted-foreground">Nothing. All handed on.</p>
            ) : (
              <HeldWork work={data} />
            )}
          </section>
        </>
      )}
    </div>
  );
}

type Mode = "all" | "each";

/** The "one person for all" list: people who may take every piece at once. */
function allCandidates(plan: HandoverPlanResponse) {
  const lists: HandoverPerson[][] = [...plan.openTasks, ...plan.waitingReview].map(
    (task) => plan.taskCandidates[task.projectId] ?? [],
  );
  if (plan.branches.length > 0) lists.push(plan.branchCandidates);
  return peopleForAll(lists);
}

function PersonSelect({
  label,
  people,
  value,
  onChange,
}: {
  label: string;
  people: HandoverPerson[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(field, "w-full sm:w-56")}
    >
      <option value="">Leave for now</option>
      {people.map((person) => (
        <option key={person.id} value={person.id}>
          {person.name}
        </option>
      ))}
    </select>
  );
}

/** /admin/handover/$id: owners and admins choose who takes each piece, then end or revoke. Nothing moves silently. */
export function HandoverWizard({
  memberId,
  action,
}: {
  memberId: string;
  action: "end" | "revoke";
}) {
  const queryClient = useQueryClient();
  const plan = useQuery(handoverPlanQuery(memberId));
  const [mode, setMode] = useState<Mode>("all");
  const [allTo, setAllTo] = useState("");
  const [picks, setPicks] = useState<Record<string, string>>({});
  const pick = (key: string, id: string) => setPicks((p) => ({ ...p, [key]: id }));

  const submit = useMutation({
    mutationFn: (body: HandOverRequest) =>
      api.post(handOverResponseSchema, `/api/members/${memberId}/handover`, body),
    onSuccess: () => queryClient.invalidateQueries(),
  });

  const data = plan.data;
  const everyone = data ? allCandidates(data) : [];
  const nothingHeld = data
    ? data.openTasks.length + data.waitingReview.length + data.branches.length === 0
    : false;
  const effectiveMode: Mode = everyone.length === 0 && !nothingHeld ? "each" : mode;

  const request = (): HandOverRequest => {
    if (!data) return { action };
    const to = (key: string) => (effectiveMode === "all" ? allTo : (picks[key] ?? ""));
    return {
      action,
      tasks: data.openTasks.flatMap((t) =>
        to(`t:${t.id}`) ? [{ taskId: t.id, toId: to(`t:${t.id}`) }] : [],
      ),
      reviews: data.waitingReview.flatMap((t) =>
        to(`r:${t.id}`) ? [{ taskId: t.id, toId: to(`r:${t.id}`) }] : [],
      ),
      branches: data.branches.flatMap((b) =>
        to(`b:${b.id}`) ? [{ projectId: b.id, toId: to(`b:${b.id}`) }] : [],
      ),
    };
  };

  const verb = action === "revoke" ? "Revoke access" : "End now";

  if (submit.isSuccess && data) {
    const { moved, left } = submit.data;
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 pt-6 pb-10 md:px-8 md:pt-7">
        <section data-testid="handover-done" className={card}>
          <h1 className="text-title font-bold tracking-[-0.02em]">
            {action === "revoke"
              ? `${data.member.name}'s access is off`
              : `${data.member.name} has left the team`}
          </h1>
          <p className="text-base text-secondary-foreground">
            {plural(moved, "piece of work", "pieces of work")} handed on.
            {left > 0
              ? action === "revoke"
                ? ` ${plural(left, "piece stays", "pieces stay")} with them until their end date, then goes to the branch owner.`
                : ` ${plural(left, "piece goes", "pieces go")} to the branch owner within a day.`
              : ""}
          </p>
          <div className="flex flex-wrap gap-2">
            <Link to="/certificates/new" search={{ member: memberId }} className={primary}>
              Issue certificate
            </Link>
            <Link to="/admin" className={secondary}>
              Back to members
            </Link>
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5 px-5 pt-6 pb-10 md:px-8 md:pt-7">
      <Link
        to="/admin"
        className="flex min-h-11 items-center gap-1 self-start text-sm font-semibold text-link no-underline"
      >
        <BackIcon size={18} /> Members
      </Link>
      {plan.isPending && <ListSkeleton />}
      {plan.isError && (
        <p role="alert" className="text-sm text-danger">
          {errorText(plan.error, "Couldn't load their work. Reload to try again.")}
        </p>
      )}
      {data && (
        <>
          <div className="flex flex-col gap-0.5">
            <h1 className="text-title font-bold tracking-[-0.02em]">
              {action === "revoke" ? "Revoke" : "End"} {data.member.name}
            </h1>
            <p className="text-base text-muted-foreground">
              {nothingHeld
                ? "They hold no open work."
                : `${heldSummary(data)}. Choose who takes each.`}
            </p>
          </div>

          {!nothingHeld && (
            <section className={card}>
              {everyone.length > 0 && (
                <div
                  role="radiogroup"
                  aria-label="How to hand over"
                  className="grid grid-cols-2 gap-2"
                >
                  {(
                    [
                      ["all", "One person for all"],
                      ["each", "One by one"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={effectiveMode === value}
                      onClick={() => setMode(value)}
                      className={cn(
                        "min-h-11 cursor-pointer rounded-md border px-3 text-base font-semibold",
                        effectiveMode === value
                          ? "border-link bg-accent text-link"
                          : "border-border bg-background text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {everyone.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  Nobody can take all of it, so choose for each piece.
                </p>
              )}

              {effectiveMode === "all" ? (
                <div className="flex flex-col gap-2">
                  <label className={sectionTitle} htmlFor="handover-all">
                    Who takes everything
                  </label>
                  <select
                    id="handover-all"
                    value={allTo}
                    onChange={(e) => setAllTo(e.target.value)}
                    className={field}
                  >
                    <option value="">Leave for now</option>
                    {everyone.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                      </option>
                    ))}
                  </select>
                  <HeldWork work={data} />
                </div>
              ) : (
                <div className="flex flex-col gap-4">
                  {(
                    [
                      ["Open tasks", "t", data.openTasks],
                      ["Waiting for their review", "r", data.waitingReview],
                    ] as const
                  ).map(
                    ([title, prefix, list]) =>
                      list.length > 0 && (
                        <div key={prefix} className="flex flex-col gap-1">
                          <h2 className={sectionTitle}>{title}</h2>
                          {list.map((task) => (
                            <div
                              key={task.id}
                              data-testid="handover-item"
                              className="flex flex-col gap-1.5 border-t border-muted py-2 first-of-type:border-t-0 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="flex min-w-0 flex-col">
                                <span className="truncate text-base font-semibold">
                                  {task.title}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  {task.projectName}
                                </span>
                              </div>
                              <PersonSelect
                                label={`Who takes ${task.title}`}
                                people={data.taskCandidates[task.projectId] ?? []}
                                value={picks[`${prefix}:${task.id}`] ?? ""}
                                onChange={(id) => pick(`${prefix}:${task.id}`, id)}
                              />
                            </div>
                          ))}
                        </div>
                      ),
                  )}
                  {data.branches.length > 0 && (
                    <div className="flex flex-col gap-1">
                      <h2 className={sectionTitle}>Branches they own</h2>
                      {data.branches.map((branch) => (
                        <div
                          key={branch.id}
                          data-testid="handover-item"
                          className="flex flex-col gap-1.5 border-t border-muted py-2 first-of-type:border-t-0 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <span className="truncate text-base font-semibold">{branch.name}</span>
                          <PersonSelect
                            label={`Who takes ${branch.name}`}
                            people={data.branchCandidates}
                            value={picks[`b:${branch.id}`] ?? ""}
                            onChange={(id) => pick(`b:${branch.id}`, id)}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}

          {data.note && (
            <section className={card}>
              <h2 className={sectionTitle}>Their handover note</h2>
              <Markdown source={data.note.md} />
            </section>
          )}

          <section className="flex flex-col gap-2">
            <p className="text-sm text-secondary-foreground">
              {action === "revoke"
                ? "All their devices sign out. Anything left stays with them until their end date, then goes to the branch owner. You can restore them from Members."
                : "They're signed out now and can't sign in again. Anything left goes to the branch owner within a day."}
            </p>
            <button
              type="button"
              disabled={submit.isPending}
              onClick={() => submit.mutate(request())}
              className={danger}
            >
              {submit.isPending ? "Working…" : verb}
            </button>
            {submit.isError && (
              <p role="alert" className="text-sm text-danger">
                {errorText(submit.error)}
              </p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
