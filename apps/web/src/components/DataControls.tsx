import {
  ApiError,
  confirmationMatches,
  type DataExport,
  type DataExportKind,
  dataExportListSchema,
  dataExportSchema,
  EXPORT_KEEP_DAYS,
  exportLinkResponseSchema,
  type MemberSummary,
  okResponseSchema,
  queryKeys,
  TEAM_DELETION_GRACE_DAYS,
  teamDeletionResponseSchema,
} from "@tishu/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import { ErrorNote } from "@/components/ErrorNote";
import { api } from "@/lib/api";
import { formatBytes } from "@/lib/data-controls";
import { meQuery, useCan, useMe, useTeamTimeZone } from "@/lib/me";

// Step 5.06: no design file. Built from the tokens and the Team page's cards; screenshots wait for the owner's approval.

const sectionTitle = "text-sm font-semibold text-muted-foreground";
const card = "flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3.5";
const primary =
  "min-h-11 cursor-pointer rounded-lg bg-button px-4 text-base font-semibold text-button-foreground hover:bg-button-hover disabled:cursor-default disabled:opacity-60";
const secondary =
  "min-h-11 cursor-pointer rounded-lg border border-border px-4 text-base font-semibold hover:bg-muted disabled:cursor-default disabled:opacity-60";
const danger =
  "min-h-11 cursor-pointer rounded-lg border border-danger px-4 text-base font-semibold text-danger hover:bg-danger-soft disabled:cursor-default disabled:opacity-60";
const input =
  "min-h-11 rounded-lg border border-border bg-background px-3 text-base text-foreground";

function dayName(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone,
  }).format(ms);
}

/** Waits this long between pieces, so an open page doesn't hammer the server. */
const PIECE_GAP_MS = 400;

/**
 * The newest export of one kind, and the means to start one and fetch its link. While this page is open it builds the
 * export piece by piece; when the page is closed the server's cron carries on more slowly.
 */
function useExport(kind: DataExportKind) {
  const queryClient = useQueryClient();
  const key = [...queryKeys.dataExports, kind];
  const list = useQuery({
    queryKey: key,
    queryFn: () => api.get(dataExportListSchema, `/api/exports?kind=${kind}`),
  });
  const latest = list.data?.exports[0] ?? null;
  const put = (next: DataExport) =>
    queryClient.setQueryData(key, (old: { exports: DataExport[] } | undefined) => ({
      exports: [next, ...(old?.exports ?? []).filter((e) => e.id !== next.id)],
    }));

  const start = useMutation({
    mutationFn: () => api.post(dataExportSchema, "/api/exports", { kind }),
    onSuccess: put,
  });
  const piece = useMutation({
    mutationFn: (id: string) => api.post(dataExportSchema, `/api/exports/${id}/continue`, {}),
    onSuccess: put,
  });
  const link = useMutation({
    mutationFn: (id: string) => api.post(exportLinkResponseSchema, `/api/exports/${id}/link`, {}),
    // The link is on the files hostname and downloads as an attachment, so this page stays where it is.
    onSuccess: ({ url }) => window.location.assign(url),
  });

  const buildingId = latest?.status === "building" ? latest.id : null;
  const progress = latest?.progress ?? 0;
  const { mutate: buildPiece, isPending: buildingNow, isError: pieceFailed } = piece;
  useEffect(() => {
    if (buildingId === null || buildingNow || pieceFailed) return;
    const timer = window.setTimeout(() => buildPiece(buildingId), PIECE_GAP_MS);
    return () => window.clearTimeout(timer);
  }, [buildingId, progress, buildingNow, pieceFailed, buildPiece]);

  return { list, latest, start, piece, link };
}

function ExportCard({ kind, intro }: { kind: DataExportKind; intro: string }) {
  const timeZone = useTeamTimeZone();
  const { list, latest, start, piece, link } = useExport(kind);
  const label = kind === "team" ? "Export the team" : "Download my data";
  const building = latest?.status === "building";

  return (
    <div className={card} data-testid={`export-${kind}`}>
      <p className="text-base leading-normal text-secondary-foreground">{intro}</p>
      {latest?.status === "building" && (
        <div className="flex flex-col gap-1.5" role="status">
          <div className="text-sm text-muted-foreground">
            Building the zip… {latest.progress}%. You can leave this page; it carries on, more
            slowly.
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-label="Export progress"
            aria-valuenow={latest.progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="h-full bg-link" style={{ width: `${latest.progress}%` }} />
          </div>
        </div>
      )}
      {latest?.status === "ready" && latest.expiresAt !== null && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted-foreground">
            Ready{latest.bytes !== null ? `, ${formatBytes(latest.bytes)}` : ""}. You can download
            it until {dayName(latest.expiresAt, timeZone)}; then it is deleted.
          </p>
          <button
            type="button"
            className={primary}
            disabled={link.isPending}
            onClick={() => link.mutate(latest.id)}
          >
            {link.isPending ? "Getting the link…" : "Download the zip"}
          </button>
        </div>
      )}
      {latest?.status === "failed" && (
        <p role="alert" className="text-sm text-danger">
          The last export stopped part way, because a file changed while it was being copied. Start
          it again.
        </p>
      )}
      {list.isError && (
        <ErrorNote error={list.error} fallback="Couldn't load your exports. Reload to try again." />
      )}
      {start.isError && <ErrorNote error={start.error} fallback="That didn't start. Try again." />}
      {piece.isError && (
        <ErrorNote error={piece.error} fallback="The export paused. Reload the page to carry on." />
      )}
      {link.isError && (
        <ErrorNote error={link.error} fallback="Couldn't get the download link. Try again." />
      )}
      {!building && (
        <button
          type="button"
          className={latest?.status === "ready" ? secondary : primary}
          disabled={start.isPending || list.isPending}
          onClick={() => start.mutate()}
        >
          {start.isPending ? "Starting…" : latest?.status === "ready" ? "Export again" : label}
        </button>
      )}
    </div>
  );
}

/** For everyone: what they wrote and what is recorded about them, as a zip. */
export function YourDataSection() {
  const allowed = useCan("export_own_data");
  if (!allowed) return null;
  return (
    <section className="flex max-w-md flex-col gap-2.5" aria-labelledby="your-data-title">
      <h2 id="your-data-title" className={sectionTitle}>
        Your data
      </h2>
      <ExportCard
        kind="personal"
        intro={`A zip of your profile, what you wrote and the files you uploaded, as JSON. The link works for ${EXPORT_KEEP_DAYS} days.`}
      />
      <Link to="/what-we-store" className="min-h-11 self-start py-2 text-sm text-link">
        What TishU stores
      </Link>
    </section>
  );
}

/** Owner only: export the whole team, and delete it. */
export function TeamDataSection() {
  const exports = useCan("export_team");
  const deletes = useCan("delete_team");
  if (!exports && !deletes) return null;
  return (
    <section className="flex max-w-md flex-col gap-2.5" aria-labelledby="team-data-title">
      <h2 id="team-data-title" className={sectionTitle}>
        Team data
      </h2>
      {exports && (
        <ExportCard
          kind="team"
          intro="Every table of the team as JSON, and a folder with every file. Only owners can do this."
        />
      )}
      {deletes && <DeleteTeamCard />}
    </section>
  );
}

function DeleteTeamCard() {
  const me = useMe();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const teamName = me?.team.name ?? "";
  const remove = useMutation({
    mutationFn: () =>
      api.post(teamDeletionResponseSchema, "/api/team/deletion", { confirm: typed }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: meQuery.queryKey }),
  });

  return (
    <div className={card} data-testid="delete-team">
      <p className="text-base leading-normal text-secondary-foreground">
        Deleting closes the team for everyone at once. For {TEAM_DELETION_GRACE_DAYS} days you can
        undo it; after that every task, file and member is removed for good. Export the team first
        if you want a copy.
      </p>
      {!open ? (
        <button type="button" className={danger} onClick={() => setOpen(true)}>
          Delete this team
        </button>
      ) : (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            remove.mutate();
          }}
        >
          <label htmlFor={inputId} className="text-sm font-semibold">
            Type the team&apos;s name, {teamName}, to confirm
          </label>
          <input
            id={inputId}
            className={input}
            value={typed}
            autoComplete="off"
            onChange={(event) => setTyped(event.target.value)}
          />
          {remove.isError && (
            <ErrorNote error={remove.error} fallback="The team wasn't deleted. Try again." />
          )}
          {remove.error instanceof ApiError && remove.error.code === "billing_still_active" && (
            <Link to="/admin/usage" className="min-h-11 py-2 text-sm text-link">
              Go to billing
            </Link>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              className={danger}
              disabled={!confirmationMatches(typed, teamName) || remove.isPending}
            >
              {remove.isPending ? "Deleting…" : "Delete the team"}
            </button>
            <button
              type="button"
              className={secondary}
              onClick={() => {
                setOpen(false);
                setTyped("");
                remove.reset();
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/**
 * Shown in place of the app while the team waits out its grace period. The server refuses everything else anyway; this
 * says why, and gives the owner the way back.
 */
export function DeletionNotice() {
  const me = useMe();
  const timeZone = useTeamTimeZone();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isOwner = useCan("delete_team");
  const undo = useMutation({
    mutationFn: () => api.delete(teamDeletionResponseSchema, "/api/team/deletion"),
    onSuccess: () => queryClient.invalidateQueries(),
  });
  const signOut = useMutation({
    mutationFn: () => api.post(okResponseSchema, "/api/auth/signout", {}),
    onSettled: async () => {
      queryClient.clear();
      await navigate({ to: "/signin", replace: true });
    },
  });
  if (!me?.deletion) return null;

  return (
    <div
      className="flex min-h-dvh flex-col items-center bg-background px-5 py-10 text-foreground"
      data-testid="deletion-notice"
    >
      <div className="flex w-full max-w-md flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-title font-bold tracking-[-0.02em]">
            {me.team.name} is being deleted
          </h1>
          <p className="text-base leading-normal text-secondary-foreground">
            {isOwner
              ? `You asked to delete this team. On ${dayName(me.deletion.dueAt, timeZone)} everything in it is removed for good. Until then you can bring it back.`
              : `An owner asked to delete this team. On ${dayName(me.deletion.dueAt, timeZone)} everything in it is removed for good. Until then the team is closed.`}
          </p>
        </div>
        {isOwner && (
          <div className={card}>
            <button
              type="button"
              className={primary}
              disabled={undo.isPending}
              onClick={() => undo.mutate()}
            >
              {undo.isPending ? "Bringing it back…" : "Undo and keep the team"}
            </button>
            {undo.isError && (
              <ErrorNote error={undo.error} fallback="The team wasn't brought back. Try again." />
            )}
          </div>
        )}
        {isOwner ? (
          <ExportCard kind="team" intro="Download a copy of the whole team before it goes." />
        ) : (
          <ExportCard
            kind="personal"
            intro="You can still download what you wrote and what is recorded about you."
          />
        )}
        <button
          type="button"
          className={secondary}
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          Sign out
        </button>
      </div>
    </div>
  );
}

/** Owner only, for someone who has left: remove their personal details and keep the team's work. */
export function EraseMemberForm({ member, onDone }: { member: MemberSummary; onDone: () => void }) {
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const inputId = useId();
  const erase = useMutation({
    mutationFn: () =>
      api.post(okResponseSchema, `/api/members/${member.id}/erase`, { confirm: typed }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.members });
      onDone();
    },
  });

  return (
    <form
      className="flex flex-col gap-3"
      data-testid="erase-member"
      onSubmit={(event) => {
        event.preventDefault();
        erase.mutate();
      }}
    >
      <h2 className="text-lg font-bold">Remove {member.name}&apos;s personal data</h2>
      <p className="text-base leading-normal text-secondary-foreground">
        Their tasks, comments and guides stay with the team under the name &ldquo;Former
        member&rdquo;. Their email, photo, portfolio, captures, notes to self and sign-ins are
        deleted. This can&apos;t be undone, and they can&apos;t be restored afterwards.
      </p>
      <label htmlFor={inputId} className="text-sm font-semibold">
        Type their name, {member.name}, to confirm
      </label>
      <input
        id={inputId}
        className={input}
        value={typed}
        autoComplete="off"
        onChange={(event) => setTyped(event.target.value)}
      />
      {erase.isError && (
        <ErrorNote error={erase.error} fallback="Their data wasn't removed. Try again." />
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          className={danger}
          disabled={!confirmationMatches(typed, member.name) || erase.isPending}
        >
          {erase.isPending ? "Removing…" : "Remove their data"}
        </button>
        <button type="button" className={secondary} onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}
