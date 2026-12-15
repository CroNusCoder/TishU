import {
  type DraftSection,
  formatMonth,
  formatZonedDateTime,
  markdownToPlainText,
  numbersNotInFacts,
  queryKeys,
  recentMonths,
  sectionsToMarkdown,
  traceNumbers,
  UPDATE_AUDIENCE_LABELS,
  UPDATE_AUDIENCES,
  UPDATE_BODY_MAX,
  type UpdateAudience,
  type UpdateDetail,
  type UpdateFact,
  updateOutline,
  zonedDay,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { BackIcon } from "@/components/icons";
import { ErrorNote } from "@/components/ErrorNote";
import { ListSkeleton } from "@/components/Skeleton";
import { useAiAvailable } from "@/lib/ai";
import { useCan, useTeamTimeZone } from "@/lib/me";
import {
  createUpdate,
  deleteUpdate,
  downloadMarkdown,
  fetchMonthFacts,
  fetchMonthlyDraft,
  saveUpdate,
  updateQuery,
  updatesQuery,
} from "@/lib/updates";

// Step 4.08: monthly updates. No design file: built from the tokens and the weekly review screens. Every number in a
// draft comes from the month's facts, shown beside it with where it came from; nothing is sent or published from here.

const card = "flex flex-col gap-3 rounded-lg border border-border bg-card p-4";
const sectionTitle = "text-md font-semibold text-foreground";
const muted = "text-base text-muted-foreground";
const fieldLabel = "text-sm font-semibold text-muted-foreground";
const field =
  "min-h-11 min-w-0 rounded-md border border-border bg-background px-2 text-base text-foreground";
const primary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md bg-button px-4 text-md font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60";
const secondary =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-foreground disabled:cursor-default disabled:opacity-60";
const danger =
  "flex min-h-11 cursor-pointer items-center justify-center rounded-md border border-border bg-background px-3 text-base font-semibold text-danger disabled:cursor-default disabled:opacity-60";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** A fact's source: a page inside TishU, opened without leaving the app. */
function SourceLink({ source }: { source: UpdateFact["source"] }) {
  const router = useRouter();
  return (
    <a
      href={source.path}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        router.history.push(source.path);
      }}
      className="text-sm font-semibold text-link"
    >
      {source.label}
    </a>
  );
}

/** The facts the draft may use, each with its value and where it came from. */
export function FactList({ facts }: { facts: readonly UpdateFact[] }) {
  if (facts.length === 0) {
    return (
      <p className={muted}>No facts for this month yet: nothing was approved, due or decided.</p>
    );
  }
  return (
    <ul data-testid="update-facts" className="flex flex-col divide-y divide-border">
      {facts.map((fact) => (
        <li key={fact.id} className="flex flex-col gap-0.5 py-2 first:pt-0 last:pb-0">
          <span className="text-base text-foreground">
            {fact.label}
            {fact.value !== null && (
              <>
                {": "}
                <span className="font-semibold tabular-nums">{fact.value}</span>
              </>
            )}
          </span>
          <SourceLink source={fact.source} />
        </li>
      ))}
    </ul>
  );
}

/** Each number in the text beside the facts it came from, and a warning for any that no fact holds. */
export function NumberSources({ text, facts }: { text: string; facts: readonly UpdateFact[] }) {
  const traced = traceNumbers(text, facts).numbers;
  const unknown = numbersNotInFacts(text, facts);
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  return (
    <div className="flex flex-col gap-2">
      {unknown.length > 0 && (
        <p
          data-testid="update-unknown-numbers"
          className="rounded-md bg-warn-soft px-3 py-2 text-base text-warn"
        >
          {unknown.length === 1 ? "This number isn't" : "These numbers aren't"} in the facts:{" "}
          <span className="font-semibold">{unknown.join(", ")}</span>. Check{" "}
          {unknown.length === 1 ? "it" : "them"} before you send the update.
        </p>
      )}
      {traced.length > 0 && (
        <ul data-testid="update-numbers" className="flex flex-col gap-1">
          {traced.map((number) => {
            const fact = byId.get(number.factIds[0] ?? "");
            if (!fact) return null;
            return (
              <li key={number.text} className="flex flex-wrap items-baseline gap-x-2 text-base">
                <span className="min-w-8 font-semibold tabular-nums">{number.text}</span>
                <span className="text-muted-foreground">{fact.label}</span>
                <SourceLink source={fact.source} />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={card}>
      <h2 className={sectionTitle}>{title}</h2>
      {children}
    </section>
  );
}

/** The editor: the text, where its numbers came from, and the month's facts. */
function Editor({
  body,
  setBody,
  facts,
  dropped,
  actions,
  factsNote,
}: {
  body: string;
  setBody: (body: string) => void;
  facts: readonly UpdateFact[];
  dropped: number;
  actions: ReactNode;
  factsNote: string;
}) {
  return (
    <div className="grid max-w-5xl grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
      <div className="flex min-w-0 flex-col gap-4">
        <Section title="The update">
          {dropped > 0 && (
            <p data-testid="update-dropped" className={muted}>
              {plural(dropped, "sentence was", "sentences were")} left out because{" "}
              {dropped === 1 ? "its numbers weren't" : "their numbers weren't"} in the facts.
            </p>
          )}
          <label className="flex flex-col gap-1.5">
            <span className={muted}>Edit it as you like. Markdown works.</span>
            <textarea
              data-testid="update-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              rows={16}
              maxLength={UPDATE_BODY_MAX}
              className="min-h-11 rounded-md border border-border bg-background p-2 text-base leading-normal text-foreground"
            />
          </label>
          {actions}
        </Section>
        <Section title="Where the numbers come from">
          <NumberSources text={body} facts={facts} />
          {numbersNotInFacts(body, facts).length === 0 &&
            traceNumbers(body, facts).numbers.length === 0 && (
              <p className={muted}>No numbers in the update yet.</p>
            )}
        </Section>
      </div>
      <Section title="The facts">
        <p className={muted}>{factsNote}</p>
        <FactList facts={facts} />
      </Section>
    </div>
  );
}

/** Copy as plain text and download as markdown: the two ways an update leaves TishU, both by the owner's hand. */
function ShareButtons({
  month,
  audience,
  body,
}: {
  month: string;
  audience: UpdateAudience;
  body: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <button
        type="button"
        className={secondary}
        disabled={body.trim() === ""}
        onClick={() => {
          void navigator.clipboard.writeText(markdownToPlainText(body)).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          });
        }}
      >
        {copied ? "Copied" : "Copy as plain text"}
      </button>
      <button
        type="button"
        className={secondary}
        disabled={body.trim() === ""}
        onClick={() => downloadMarkdown(month, audience, body)}
      >
        Download markdown
      </button>
    </>
  );
}

interface NewDraft {
  month: string;
  audience: UpdateAudience;
  body: string;
  facts: UpdateFact[];
  dropped: number;
}

const draftDropped = (sections: readonly DraftSection[]) =>
  sections.reduce((sum, section) => sum + section.dropped, 0);

function NewUpdate({ onClose }: { onClose: () => void }) {
  const timeZone = useTeamTimeZone();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [months] = useState(() => recentMonths(zonedDay(Date.now(), timeZone).slice(0, 7)));
  const [month, setMonth] = useState(months[1] ?? months[0] ?? "");
  const [audience, setAudience] = useState<UpdateAudience>("team");
  const [draft, setDraft] = useState<NewDraft | null>(null);
  const aiOn = useAiAvailable();

  const ai = useMutation({
    mutationFn: () => fetchMonthlyDraft({ month, audience }),
    onSuccess: (result) =>
      setDraft({
        month: result.month,
        audience: result.audience,
        body: sectionsToMarkdown(result.sections),
        facts: result.facts,
        dropped: draftDropped(result.sections),
      }),
  });
  const byHand = useMutation({
    mutationFn: () => fetchMonthFacts(month),
    onSuccess: (result) =>
      setDraft({ month, audience, body: updateOutline(), facts: result.facts, dropped: 0 }),
  });
  const save = useMutation({
    mutationFn: (current: NewDraft) =>
      createUpdate({ month: current.month, audience: current.audience, bodyMd: current.body }),
    onSuccess: async (saved) => {
      client.setQueryData(queryKeys.update(saved.id), saved);
      void client.invalidateQueries({ queryKey: queryKeys.updates });
      await navigate({ to: "/updates/$id", params: { id: saved.id } });
    },
  });

  if (draft) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-md font-semibold text-foreground">
          {formatMonth(draft.month)}, for {UPDATE_AUDIENCE_LABELS[draft.audience].toLowerCase()}.
          Not saved yet.
        </p>
        <Editor
          body={draft.body}
          setBody={(body) => setDraft({ ...draft, body })}
          facts={draft.facts}
          dropped={draft.dropped}
          factsNote="Taken from the team's work just now. Saving keeps them with the update."
          actions={
            <>
              {save.isError && (
                <ErrorNote error={save.error} fallback="That didn't save. Try again." />
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primary}
                  disabled={save.isPending || draft.body.trim() === ""}
                  onClick={() => save.mutate(draft)}
                >
                  Save update
                </button>
                <ShareButtons month={draft.month} audience={draft.audience} body={draft.body} />
                <button type="button" className={secondary} onClick={onClose}>
                  Discard
                </button>
              </div>
            </>
          }
        />
      </div>
    );
  }

  const busy = ai.isPending || byHand.isPending;
  return (
    <section className={`${card} max-w-xl`} data-testid="update-new">
      <h2 className={sectionTitle}>Write an update</h2>
      <p className={muted}>
        It follows one outline: highlights, progress on goals, what slipped and why, what is next,
        and asks. Every number comes from the team's work in that month.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={fieldLabel}>Month</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)} className={field}>
            {months.map((m) => (
              <option key={m} value={m}>
                {formatMonth(m)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5">
          <span className={fieldLabel}>For</span>
          <select
            value={audience}
            onChange={(e) => setAudience(e.target.value as UpdateAudience)}
            className={field}
          >
            {UPDATE_AUDIENCES.map((a) => (
              <option key={a} value={a}>
                {UPDATE_AUDIENCE_LABELS[a]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {(ai.isError || byHand.isError) && (
        <ErrorNote
          error={ai.error ?? byHand.error}
          fallback="We couldn't put the month together. Try again."
        />
      )}
      <div className="flex flex-wrap gap-2">
        {aiOn && (
          <button type="button" className={primary} disabled={busy} onClick={() => ai.mutate()}>
            {ai.isPending ? "Drafting…" : "Draft it for me"}
          </button>
        )}
        <button
          type="button"
          className={aiOn ? secondary : primary}
          disabled={busy}
          onClick={() => byHand.mutate()}
        >
          Write it myself
        </button>
        <button type="button" className={secondary} onClick={onClose}>
          Cancel
        </button>
      </div>
      {aiOn && (
        <p className="text-sm text-muted-foreground">
          The draft is only for you to edit. Nothing is saved or sent until you do it.
        </p>
      )}
    </section>
  );
}

export function UpdatesScreen() {
  const allowed = useCan("manage_updates");
  const timeZone = useTeamTimeZone();
  const list = useQuery({ ...updatesQuery, enabled: allowed });
  const [writing, setWriting] = useState(false);

  return (
    <div className="flex flex-col gap-5 px-5 pt-6 pb-6 md:gap-[22px] md:px-8 md:pt-7 md:pb-10">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/review"
          aria-label="Back to weekly reviews"
          className="flex size-11 items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="text-title font-bold tracking-[-0.02em]">Monthly updates</h1>
      </div>
      {!allowed && (
        <p className={`${muted} max-w-xl`}>Monthly updates are for the team's owners and admins.</p>
      )}
      {allowed && (
        <>
          <p className={`${muted} max-w-xl`}>
            A monthly note for the team, a mentor or investors, written from what the team did. Only
            owners and admins see these.
          </p>
          {writing ? (
            <NewUpdate onClose={() => setWriting(false)} />
          ) : (
            <div>
              <button type="button" className={primary} onClick={() => setWriting(true)}>
                Write an update
              </button>
            </div>
          )}
          {list.isPending && <ListSkeleton className="max-w-xl" />}
          {list.isError && (
            <ErrorNote
              error={list.error}
              fallback="We couldn't load the updates. Reload to try again."
            />
          )}
          {list.data && list.data.updates.length === 0 && !writing && (
            <p className={`${muted} max-w-xl`} data-testid="updates-empty">
              No updates saved yet.
            </p>
          )}
          {list.data && list.data.updates.length > 0 && (
            <ul
              data-testid="updates-list"
              className="flex max-w-xl flex-col divide-y divide-border rounded-lg border border-border bg-card"
            >
              {list.data.updates.map((update) => (
                <li key={update.id}>
                  <Link
                    to="/updates/$id"
                    params={{ id: update.id }}
                    className="flex min-h-11 flex-col gap-0.5 px-4 py-3 no-underline hover:bg-muted"
                  >
                    <span className="text-base font-semibold text-foreground">
                      {formatMonth(update.month)} · {UPDATE_AUDIENCE_LABELS[update.audience]}
                    </span>
                    <span className="text-sm text-muted-foreground">
                      Saved {formatZonedDateTime(update.updatedAt, timeZone)}
                      {update.updatedBy ? ` by ${update.updatedBy}` : ""}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function SavedUpdate({ update }: { update: UpdateDetail }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const timeZone = useTeamTimeZone();
  const [body, setBody] = useState(update.bodyMd);
  const [deleting, setDeleting] = useState(false);
  const save = useMutation({
    mutationFn: () => saveUpdate(update.id, body),
    onSuccess: (saved) => {
      client.setQueryData(queryKeys.update(saved.id), saved);
      void client.invalidateQueries({ queryKey: queryKeys.updates });
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteUpdate(update.id),
    onSuccess: async () => {
      client.removeQueries({ queryKey: queryKeys.update(update.id) });
      void client.invalidateQueries({ queryKey: queryKeys.updates });
      await navigate({ to: "/updates" });
    },
  });
  const unchanged = body === update.bodyMd;

  return (
    <Editor
      body={body}
      setBody={setBody}
      facts={update.facts}
      dropped={0}
      factsNote={`Taken from the team's work when the update was first saved. Last saved ${formatZonedDateTime(update.updatedAt, timeZone)}.`}
      actions={
        <>
          {(save.isError || remove.isError) && (
            <ErrorNote error={save.error ?? remove.error} fallback="That didn't work. Try again." />
          )}
          {deleting ? (
            <div className="flex flex-col gap-2 rounded-md border border-border bg-background p-3">
              <p className="text-base text-foreground">
                Delete this update? It can't be brought back.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={danger}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate()}
                >
                  Delete
                </button>
                <button type="button" className={secondary} onClick={() => setDeleting(false)}>
                  Keep it
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                className={primary}
                disabled={save.isPending || unchanged || body.trim() === ""}
                onClick={() => save.mutate()}
              >
                {save.isSuccess && unchanged ? "Saved" : "Save"}
              </button>
              <ShareButtons month={update.month} audience={update.audience} body={body} />
              <button type="button" className={danger} onClick={() => setDeleting(true)}>
                Delete
              </button>
            </div>
          )}
        </>
      }
    />
  );
}

export function UpdateScreen({ id }: { id: string }) {
  const allowed = useCan("manage_updates");
  const query = useQuery({ ...updateQuery(id), enabled: allowed });
  const update = query.data;
  return (
    <div className="flex flex-col gap-4 px-5 pt-6 pb-6 md:px-8 md:pt-7 md:pb-10">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          to="/updates"
          aria-label="Back to monthly updates"
          className="flex size-11 items-center justify-center text-foreground"
        >
          <BackIcon size={22} />
        </Link>
        <h1 className="text-title font-bold tracking-[-0.02em]">
          {update
            ? `${formatMonth(update.month)} · ${UPDATE_AUDIENCE_LABELS[update.audience]}`
            : "Monthly update"}
        </h1>
      </div>
      {!allowed && (
        <p className={`${muted} max-w-xl`}>Monthly updates are for the team's owners and admins.</p>
      )}
      {allowed && query.isPending && <ListSkeleton className="max-w-xl" />}
      {query.isError && (
        <ErrorNote
          error={query.error}
          fallback="We couldn't load this update. Reload to try again."
        />
      )}
      {update && <SavedUpdate key={update.id} update={update} />}
    </div>
  );
}
