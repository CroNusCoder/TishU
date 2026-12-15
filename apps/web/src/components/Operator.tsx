import {
  ApiError,
  type OperatorAuditEntry,
  type OperatorGalleryItem,
  operatorGalleryResponseSchema,
  operatorAuditResponseSchema,
  type OperatorMe,
  operatorMeSchema,
  OPERATOR_NOTE_MAX,
  type OperatorTeam,
  operatorTeamResponseSchema,
  operatorTeamsResponseSchema,
  type OperatorWaitlistEntry,
  operatorWaitlistResponseSchema,
  type PlanId,
  STATUS_NOTE_MAX,
  type StatusLevel,
  statusResponseSchema,
} from "@tishu/shared";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { z } from "zod";
import { ErrorNote } from "@/components/ErrorNote";
import { GallerySteps } from "@/components/Gallery";
import { ListSkeleton } from "@/components/Skeleton";
import { statusNoteKey, StatusNoteView, useStatusNote } from "@/components/StatusNote";
import { api } from "@/lib/api";
import { auditLine, formatDay, formatWhen, planLine, teamNumbers, untilDay } from "@/lib/operator";

// Step 5.07: TishU's own console, at /operator, for the people who run TishU. It has its own sign-in and its own
// short session; the API answers 404 to anyone else, so this page shows only the sign-in button until then. It shows
// numbers about teams, never their work, and every change asks for a reason that goes into the operator log.

const card = "flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5";
const primary =
  "min-h-11 cursor-pointer rounded-lg bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60";
const secondary =
  "min-h-11 cursor-pointer rounded-lg border border-border px-4 text-base font-semibold hover:bg-muted disabled:cursor-default disabled:opacity-60";
const danger =
  "min-h-11 cursor-pointer rounded-lg border border-danger px-4 text-base font-semibold text-danger hover:bg-danger-soft disabled:cursor-default disabled:opacity-60";
const input =
  "min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground";
const label = "text-sm font-semibold text-muted-foreground";

const keys = {
  me: ["operator", "me"] as const,
  teams: (q: string) => ["operator", "teams", q] as const,
  waitlist: (status: string) => ["operator", "waitlist", status] as const,
  audit: ["operator", "audit"] as const,
  gallery: (status: string) => ["operator", "gallery", status] as const,
};

/** The operator's session, or null when there isn't one (the API's 404). */
async function fetchMe(): Promise<OperatorMe | null> {
  try {
    return await api.get(operatorMeSchema, "/api/operator/me");
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

type Tab = "teams" | "waitlist" | "gallery" | "status" | "audit";
const TABS: { id: Tab; label: string }[] = [
  { id: "teams", label: "Teams" },
  { id: "waitlist", label: "Waitlist" },
  { id: "gallery", label: "Gallery" },
  { id: "status", label: "Status" },
  { id: "audit", label: "Log" },
];

export function OperatorPage() {
  const me = useQuery({ queryKey: keys.me, queryFn: fetchMe, retry: false });
  const [tab, setTab] = useState<Tab>("teams");

  return (
    <div className="flex min-h-dvh flex-col items-center bg-background px-4 py-6 text-foreground">
      <meta name="robots" content="noindex" />
      <main className="flex w-full max-w-3xl flex-col gap-5">
        <h1 className="text-title font-bold tracking-[-0.02em]">TishU operator console</h1>
        {me.isPending && <ListSkeleton />}
        {me.isError && (
          <ErrorNote
            error={me.error}
            fallback="We couldn't load the console just now. Try again in a minute."
            className="text-base"
          />
        )}
        {me.data === null && <SignedOut />}
        {me.data && (
          <>
            <SessionBar me={me.data} />
            <div role="tablist" aria-label="Console sections" className="flex flex-wrap gap-2">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={tab === t.id ? primary : secondary}
                >
                  {t.label}
                </button>
              ))}
            </div>
            <div role="tabpanel">
              {tab === "teams" && <TeamsTab />}
              {tab === "waitlist" && <WaitlistTab />}
              {tab === "gallery" && <GalleryTab />}
              {tab === "status" && <StatusTab />}
              {tab === "audit" && <AuditTab />}
            </div>
          </>
        )}
      </main>
    </div>
  );
}

function SignedOut() {
  return (
    <section className={card} data-testid="operator-signed-out">
      <p className="text-base leading-normal">
        This page is for the people who run TishU. Sign in with the Google account that&apos;s on
        the operator list.
      </p>
      <a
        href="/api/auth/google/start?for=operator"
        className={`${primary} inline-flex w-fit items-center`}
      >
        Sign in with Google
      </a>
    </section>
  );
}

function SessionBar({ me }: { me: OperatorMe }) {
  const queryClient = useQueryClient();
  const signOut = useMutation({
    mutationFn: () => api.post(z.object({ ok: z.literal(true) }), "/api/operator/signout", {}),
    onSuccess: () => queryClient.setQueryData(keys.me, null),
  });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="min-w-0 flex-1 text-base">
        Signed in as <span className="font-semibold">{me.email}</span> until{" "}
        {formatWhen(me.expiresAt)}.
        {!me.requestCounts && (
          <span className="block text-sm text-muted-foreground">
            Request counts aren&apos;t set up here, so they show as a dash.
          </span>
        )}
      </p>
      <button
        type="button"
        className={secondary}
        disabled={signOut.isPending}
        onClick={() => signOut.mutate()}
      >
        Sign out
      </button>
    </div>
  );
}

function TeamsTab() {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const searchId = useId();
  const teams = useInfiniteQuery({
    queryKey: keys.teams(q),
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams();
      if (q) params.set("q", q);
      if (pageParam) params.set("cursor", pageParam);
      const query = params.size ? `?${params.toString()}` : "";
      return api.get(operatorTeamsResponseSchema, `/api/operator/teams${query}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const list = teams.data?.pages.flatMap((page) => page.teams) ?? [];

  return (
    <section className="flex flex-col gap-3" aria-label="Teams">
      <form
        className="flex gap-2"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          setQ(typed.trim());
        }}
      >
        <label htmlFor={searchId} className="sr-only">
          Team name or id
        </label>
        <input
          id={searchId}
          className={input}
          value={typed}
          maxLength={100}
          placeholder="Team name or id"
          onChange={(event) => setTyped(event.target.value)}
        />
        <button type="submit" className={secondary}>
          Find
        </button>
      </form>
      {teams.isPending && <ListSkeleton />}
      {teams.isError && (
        <ErrorNote
          error={teams.error}
          fallback="We couldn't load the teams."
          className="text-base"
        />
      )}
      {teams.isSuccess && list.length === 0 && (
        <p className="text-base text-muted-foreground">No teams match.</p>
      )}
      <ul className="flex flex-col gap-3">
        {list.map((team) => (
          <li key={team.id}>
            <TeamCard team={team} />
          </li>
        ))}
      </ul>
      {teams.hasNextPage && (
        <button
          type="button"
          className={`${secondary} w-fit`}
          disabled={teams.isFetchingNextPage}
          onClick={() => void teams.fetchNextPage()}
        >
          Show more
        </button>
      )}
    </section>
  );
}

type Action = "plan" | "suspend" | "unsuspend" | null;

function TeamCard({ team }: { team: OperatorTeam }) {
  const [action, setAction] = useState<Action>(null);
  const deleting = team.deletionDueAt !== null;
  return (
    <article className={card} data-testid="operator-team">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h2 className="min-w-0 flex-1 text-base font-semibold break-words">{team.name}</h2>
        {team.suspendedAt !== null && (
          <span className="rounded-md bg-danger-soft px-2 py-0.5 text-sm font-semibold text-danger">
            Suspended
          </span>
        )}
        {deleting && (
          <span className="rounded-md bg-warn-soft px-2 py-0.5 text-sm font-semibold text-warn">
            Being deleted
          </span>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {planLine(team)} · since {formatDay(team.createdAt, team.timezone)} · {team.timezone}
        <span className="block font-mono text-xs break-all">{team.id}</span>
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
        {teamNumbers(team).map((n) => (
          <div key={n.label} className="flex flex-col">
            <dt className="text-sm text-muted-foreground">{n.label}</dt>
            <dd className="text-base font-semibold tabular-nums">{n.value}</dd>
          </div>
        ))}
      </dl>
      {!deleting && action === null && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={secondary} onClick={() => setAction("plan")}>
            Grant plan
          </button>
          {team.suspendedAt === null ? (
            <button type="button" className={danger} onClick={() => setAction("suspend")}>
              Suspend
            </button>
          ) : (
            <button type="button" className={secondary} onClick={() => setAction("unsuspend")}>
              Restore
            </button>
          )}
        </div>
      )}
      {action && <TeamAction team={team} action={action} onDone={() => setAction(null)} />}
    </article>
  );
}

const ACTION_WORDS: Record<Exclude<Action, null>, { title: string; button: string }> = {
  plan: { title: "Grant a plan", button: "Grant plan" },
  suspend: {
    title:
      "Suspend this team. Everyone in it can still sign in and read, but nobody can change anything.",
    button: "Suspend team",
  },
  unsuspend: { title: "Restore this team, so its people can work again.", button: "Restore team" },
};

function TeamAction({
  team,
  action,
  onDone,
}: {
  team: OperatorTeam;
  action: Exclude<Action, null>;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [plan, setPlan] = useState<PlanId>(team.plan === "team" ? "free" : "team");
  const [until, setUntil] = useState("");
  const [reason, setReason] = useState("");
  const ids = { plan: useId(), until: useId(), reason: useId() };
  const words = ACTION_WORDS[action];

  const save = useMutation({
    mutationFn: () => {
      const path = `/api/operator/teams/${encodeURIComponent(team.id)}/${action}`;
      const body =
        action === "plan"
          ? { plan, until: plan === "free" ? null : untilDay(until), reason }
          : { reason };
      return api.post(operatorTeamResponseSchema, path, body);
    },
    onSuccess: ({ team: updated }) => {
      // Put the new numbers into every loaded page of the list, then refresh the log.
      queryClient.setQueriesData<
        InfiniteData<{ teams: OperatorTeam[]; nextCursor: string | null }>
      >(
        { queryKey: ["operator", "teams"] },
        (data) =>
          data && {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              teams: page.teams.map((t) => (t.id === updated.id ? updated : t)),
            })),
          },
      );
      void queryClient.invalidateQueries({ queryKey: keys.audit });
      onDone();
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (reason.trim()) save.mutate();
  };

  return (
    <form className="flex flex-col gap-2.5 border-t border-border pt-3" onSubmit={submit}>
      <p className="text-base font-semibold">{words.title}</p>
      {action === "plan" && (
        <div className="grid gap-2.5 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.plan} className={label}>
              Plan
            </label>
            <select
              id={ids.plan}
              className={input}
              value={plan}
              onChange={(event) => setPlan(event.target.value as PlanId)}
            >
              <option value="team">Team</option>
              <option value="free">Free</option>
            </select>
          </div>
          {plan === "team" && (
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.until} className={label}>
                Last day (team&apos;s time zone), empty for no end
              </label>
              <input
                id={ids.until}
                type="date"
                className={input}
                value={until}
                onChange={(event) => setUntil(event.target.value)}
              />
            </div>
          )}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.reason} className={label}>
          Reason, for the operator log
        </label>
        <input
          id={ids.reason}
          className={input}
          value={reason}
          maxLength={OPERATOR_NOTE_MAX}
          required
          onChange={(event) => setReason(event.target.value)}
        />
      </div>
      {save.isError && (
        <ErrorNote
          error={save.error}
          fallback="That didn't work. Try again."
          className="text-base"
        />
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className={action === "suspend" ? danger : primary}
          disabled={save.isPending || !reason.trim()}
        >
          {words.button}
        </button>
        <button type="button" className={secondary} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function WaitlistTab() {
  const [status, setStatus] = useState<"waiting" | "approved">("waiting");
  const entries = useInfiniteQuery({
    queryKey: keys.waitlist(status),
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ status });
      if (pageParam) params.set("cursor", pageParam);
      return api.get(operatorWaitlistResponseSchema, `/api/operator/waitlist?${params.toString()}`);
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const list = entries.data?.pages.flatMap((page) => page.entries) ?? [];

  return (
    <section className="flex flex-col gap-3" aria-label="Waitlist">
      <div className="flex gap-2">
        {(["waiting", "approved"] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={status === s}
            className={status === s ? primary : secondary}
            onClick={() => setStatus(s)}
          >
            {s === "waiting" ? "Waiting" : "Approved"}
          </button>
        ))}
      </div>
      {entries.isPending && <ListSkeleton />}
      {entries.isError && (
        <ErrorNote
          error={entries.error}
          fallback="We couldn't load the waitlist."
          className="text-base"
        />
      )}
      {entries.isSuccess && list.length === 0 && (
        <p className="text-base text-muted-foreground">Nobody here.</p>
      )}
      <ul className="flex flex-col gap-3">
        {list.map((entry) => (
          <li key={entry.id}>
            <WaitlistCard entry={entry} />
          </li>
        ))}
      </ul>
      {entries.hasNextPage && (
        <button
          type="button"
          className={`${secondary} w-fit`}
          disabled={entries.isFetchingNextPage}
          onClick={() => void entries.fetchNextPage()}
        >
          Show more
        </button>
      )}
    </section>
  );
}

function WaitlistCard({ entry }: { entry: OperatorWaitlistEntry }) {
  const queryClient = useQueryClient();
  const approve = useMutation({
    mutationFn: () =>
      api.post(
        z.object({ ok: z.literal(true), emailed: z.boolean() }),
        `/api/operator/waitlist/${encodeURIComponent(entry.id)}/approve`,
        {},
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["operator", "waitlist"] });
      void queryClient.invalidateQueries({ queryKey: keys.audit });
    },
  });
  return (
    <article className={card} data-testid="operator-waitlist-entry">
      <p className="text-base font-semibold break-all">{entry.email}</p>
      <p className="text-sm text-muted-foreground">
        Team of {entry.teamSize} · joined {formatDay(entry.createdAt)}
        {entry.approvedAt !== null && ` · approved ${formatDay(entry.approvedAt)}`}
      </p>
      {entry.note && <p className="text-base leading-normal break-words">{entry.note}</p>}
      {approve.isError && (
        <ErrorNote
          error={approve.error}
          fallback="That didn't work. Try again."
          className="text-base"
        />
      )}
      {approve.isSuccess && (
        <p role="status" className="text-base text-ok">
          Approved.{" "}
          {approve.data.emailed ? "We emailed them." : "Email isn't set up, so tell them yourself."}
        </p>
      )}
      {entry.approvedAt === null && !approve.isSuccess && (
        <button
          type="button"
          className={`${primary} w-fit`}
          disabled={approve.isPending}
          onClick={() => approve.mutate()}
        >
          Approve
        </button>
      )}
    </article>
  );
}

// Step 5.11: templates teams sent to the public gallery. Operators see only the public copy, the same text anyone would
// see once it's approved, never the team's own template. Nothing is listed until it's approved here.
type GalleryStatusFilter = "pending" | "approved";

function GalleryTab() {
  const [status, setStatus] = useState<GalleryStatusFilter>("pending");
  const items = useQuery({
    queryKey: keys.gallery(status),
    queryFn: () => api.get(operatorGalleryResponseSchema, `/api/operator/gallery?status=${status}`),
  });
  return (
    <section className="flex flex-col gap-3" aria-label="Gallery">
      <div className="flex gap-2">
        {(["pending", "approved"] as const).map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={status === s}
            className={status === s ? primary : secondary}
            onClick={() => setStatus(s)}
          >
            {s === "pending" ? "Waiting" : "Listed"}
          </button>
        ))}
      </div>
      {items.isPending && <ListSkeleton />}
      {items.isError && (
        <ErrorNote
          error={items.error}
          fallback="We couldn't load the gallery."
          className="text-base"
        />
      )}
      {items.isSuccess && items.data.items.length === 0 && (
        <p className="text-base text-muted-foreground">Nothing here.</p>
      )}
      <ul className="flex flex-col gap-3">
        {items.data?.items.map((item) => (
          <li key={item.id}>
            <GalleryCard item={item} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function GalleryCard({ item }: { item: OperatorGalleryItem }) {
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [reason, setReason] = useState("");
  const move = useMutation({
    mutationFn: (to: "approve" | "reject" | "remove") =>
      api.post(
        z.object({ ok: z.literal(true) }),
        `/api/operator/gallery/${encodeURIComponent(item.id)}/${to}`,
        { reason: reason.trim() },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["operator", "gallery"] });
      void queryClient.invalidateQueries({ queryKey: keys.audit });
    },
  });
  return (
    <article className={card} data-testid="operator-gallery-item">
      <p className="text-base font-semibold break-words">{item.copy.title}</p>
      <p className="text-sm text-muted-foreground">
        {item.copy.steps.length} steps · sent {formatDay(item.createdAt)}
        {item.status === "approved" && ` · used ${item.uses} times`}
        {item.reports > 0 && ` · reported ${item.reports} times`}
      </p>
      {item.copy.summary && (
        <p className="text-base leading-normal break-words">{item.copy.summary}</p>
      )}
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center text-base font-semibold">
          Read the public copy
        </summary>
        <GallerySteps copy={item.copy} />
      </details>
      {move.isSuccess ? (
        <p role="status" className="text-base text-ok">
          Done.
        </p>
      ) : (
        <>
          <label htmlFor={reasonId} className={label}>
            Reason, for the log
          </label>
          <input
            id={reasonId}
            className={input}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {item.status === "pending" && (
              <>
                <button
                  type="button"
                  className={primary}
                  disabled={move.isPending}
                  onClick={() => move.mutate("approve")}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className={secondary}
                  disabled={move.isPending}
                  onClick={() => move.mutate("reject")}
                >
                  Turn down
                </button>
              </>
            )}
            {item.status === "approved" && (
              <button
                type="button"
                className={danger}
                disabled={move.isPending}
                onClick={() => move.mutate("remove")}
              >
                Remove from the gallery
              </button>
            )}
          </div>
        </>
      )}
      {move.isError && (
        <ErrorNote
          error={move.error}
          fallback="That didn't work. Try again."
          className="text-base"
        />
      )}
    </article>
  );
}

// Step 5.08: the note every signed-in person sees at the top of the app, set by hand when something is wrong.
function StatusTab() {
  const queryClient = useQueryClient();
  const current = useStatusNote();
  const note = current.data?.note ?? null;
  const [message, setMessage] = useState("");
  const [level, setLevel] = useState<StatusLevel>("info");
  const messageId = useId();
  const levelId = useId();
  const done = (data: { note: unknown }) => {
    queryClient.setQueryData(statusNoteKey, data);
    void queryClient.invalidateQueries({ queryKey: keys.audit });
  };
  const save = useMutation({
    mutationFn: () =>
      api.post(statusResponseSchema, "/api/operator/status", { message: message.trim(), level }),
    onSuccess: (data) => {
      done(data);
      setMessage("");
    },
  });
  const clear = useMutation({
    mutationFn: () => api.post(statusResponseSchema, "/api/operator/status/clear", {}),
    onSuccess: done,
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (message.trim()) save.mutate();
  };

  return (
    <section className="flex flex-col gap-3" aria-label="Status note">
      <div className={card}>
        <h2 className="text-base font-semibold">Showing now</h2>
        {current.isPending && <ListSkeleton />}
        {current.isError && (
          <ErrorNote
            error={current.error}
            fallback="We couldn't load the note."
            className="text-base"
          />
        )}
        {current.isSuccess && note === null && (
          <p className="text-base text-muted-foreground">No note. The app shows nothing.</p>
        )}
        {note && (
          <>
            <div className="overflow-hidden rounded-lg border border-border">
              <StatusNoteView note={note} />
            </div>
            <p className="text-sm text-muted-foreground">Set {formatWhen(note.updatedAt)}.</p>
            {clear.isError && (
              <ErrorNote
                error={clear.error}
                fallback="That didn't work. Try again."
                className="text-base"
              />
            )}
            <button
              type="button"
              className={`${danger} w-fit`}
              disabled={clear.isPending}
              onClick={() => clear.mutate()}
            >
              Clear the note
            </button>
          </>
        )}
      </div>
      <form className={card} onSubmit={onSubmit}>
        <h2 className="text-base font-semibold">{note ? "Replace the note" : "Set a note"}</h2>
        <p className="text-sm text-muted-foreground">
          Everyone signed in sees it at the top of every screen within 5 minutes. Plain text only.
        </p>
        <label htmlFor={messageId} className={label}>
          Message
        </label>
        <textarea
          id={messageId}
          className={`${input} min-h-24 py-2`}
          maxLength={STATUS_NOTE_MAX}
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          placeholder="Email is slow today. We're on it."
        />
        <p className="text-sm text-muted-foreground">
          {message.trim().length} of {STATUS_NOTE_MAX} characters
        </p>
        <label htmlFor={levelId} className={label}>
          Kind
        </label>
        <select
          id={levelId}
          className={input}
          value={level}
          onChange={(event) => setLevel(event.target.value as StatusLevel)}
        >
          <option value="info">Information (grey)</option>
          <option value="warning">Warning (amber)</option>
        </select>
        {save.isError && (
          <ErrorNote
            error={save.error}
            fallback="That didn't work. Try again."
            className="text-base"
          />
        )}
        {save.isSuccess && (
          <p role="status" className="text-base text-ok">
            Saved. It shows in the app now.
          </p>
        )}
        <button
          type="submit"
          className={`${primary} w-fit`}
          disabled={save.isPending || message.trim().length === 0}
        >
          Save the note
        </button>
      </form>
    </section>
  );
}

function AuditTab() {
  const log = useInfiniteQuery({
    queryKey: keys.audit,
    initialPageParam: "",
    queryFn: ({ pageParam }) =>
      api.get(
        operatorAuditResponseSchema,
        `/api/operator/audit${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ""}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const list: OperatorAuditEntry[] = log.data?.pages.flatMap((page) => page.entries) ?? [];
  return (
    <section className="flex flex-col gap-3" aria-label="Operator log">
      {log.isPending && <ListSkeleton />}
      {log.isError && (
        <ErrorNote error={log.error} fallback="We couldn't load the log." className="text-base" />
      )}
      <ol className="flex flex-col divide-y divide-border rounded-lg border border-border bg-card">
        {list.map((entry) => (
          <li
            key={entry.id}
            className="flex flex-col gap-0.5 px-3.5 py-2.5"
            data-testid="operator-log-line"
          >
            <span className="text-base break-words">{auditLine(entry)}</span>
            <span className="text-sm text-muted-foreground">
              {formatWhen(entry.at)} · {entry.operatorEmail}
            </span>
          </li>
        ))}
      </ol>
      {log.hasNextPage && (
        <button
          type="button"
          className={`${secondary} w-fit`}
          disabled={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
        >
          Show more
        </button>
      )}
    </section>
  );
}
