import {
  SHARE_PASSCODE_HEADER,
  type SharedBranchResponse,
  type SharedProject,
  type SharedTask,
} from "@tishu/shared";
import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { PublicFrame } from "@/components/Certificates";
import { ErrorNote } from "@/components/ErrorNote";
import { HealthDot } from "@/components/HealthDot";
import { ListSkeleton } from "@/components/Skeleton";
import { STATUS_LABELS as PROJECT_STATUS_LABELS } from "@/lib/map";
import { STATUS_LABELS as TASK_STATUS_LABELS } from "@/lib/tasks";
import { cn } from "@/lib/utils";

/**
 * Step 5.10: `/s/$token`, the read-only view of one branch for people outside the team. Signed out, no cookies, and
 * `noindex`. It shows only what the API sends: the branch's part of the map, health, task titles and statuses, and
 * progress; names only when the link allows them. The passcode, if any, goes in a header and is kept in memory only.
 */

type Result =
  | { kind: "ok"; data: SharedBranchResponse }
  | { kind: "passcode"; wrong: boolean }
  | { kind: "locked" }
  | { kind: "missing" };

async function loadShared(token: string, passcode: string | null): Promise<Result> {
  const res = await fetch(`/api/public/share/${encodeURIComponent(token)}`, {
    credentials: "omit",
    headers: passcode === null ? {} : { [SHARE_PASSCODE_HEADER]: passcode },
  });
  if (res.status === 401) return { kind: "passcode", wrong: false };
  if (res.status === 429) return { kind: "locked" };
  // A wrong passcode is the same 404 as a link that's gone: with a passcode typed, say the passcode may be wrong.
  if (res.status === 404)
    return passcode === null ? { kind: "missing" } : { kind: "passcode", wrong: true };
  if (!res.ok) throw new Error(String(res.status));
  return { kind: "ok", data: (await res.json()) as SharedBranchResponse };
}

const card = "flex flex-col rounded-lg border border-border bg-card";

const formatDay = (at: number) =>
  new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function Progress({ open, done }: { open: number; done: number }) {
  const total = open + done;
  const share = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <div
        className="h-1.5 w-24 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={share}
        aria-label="Done"
      >
        <div className="h-full rounded-full bg-ok" style={{ width: `${share}%` }} />
      </div>
      <span>
        {done} of {total} done
      </span>
    </div>
  );
}

function ProjectBlock({
  project,
  depth,
  tasks,
}: {
  project: SharedProject;
  depth: number;
  tasks: SharedTask[];
}) {
  return (
    <section
      className={cn(card, "gap-3 p-4")}
      style={{ marginInlineStart: `${Math.min(depth, 4) * 12}px` }}
      data-testid="shared-project"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <HealthDot level={project.health} />
          <h2 className="truncate text-base font-semibold">{project.name}</h2>
        </div>
        <span className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-sm text-muted-foreground">
          {PROJECT_STATUS_LABELS[project.status]}
        </span>
      </div>
      <Progress open={project.open} done={project.done} />
      {project.leadName !== null && (
        <p className="text-sm text-muted-foreground">Lead: {project.leadName}</p>
      )}
      {tasks.length > 0 && (
        <ul className="flex flex-col divide-y divide-border">
          {tasks.map((task, index) => (
            <li
              key={index}
              className="flex min-h-11 items-center justify-between gap-3 py-2 text-base"
            >
              <span
                className={cn(
                  "min-w-0 break-words",
                  task.status === "done" && "text-muted-foreground line-through",
                )}
              >
                {task.title}
                {task.assigneeName !== null && (
                  <span className="block text-sm text-muted-foreground">{task.assigneeName}</span>
                )}
              </span>
              <span
                className={cn(
                  "shrink-0 rounded-md px-2 py-0.5 text-sm",
                  task.status === "done" ? "bg-ok-soft text-ok" : "bg-muted text-muted-foreground",
                )}
              >
                {TASK_STATUS_LABELS[task.status]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SharedBranch({ data }: { data: SharedBranchResponse }) {
  const depthOf = new Map<number, number>();
  for (const project of data.projects) {
    depthOf.set(
      project.key,
      project.parentKey === null ? 0 : (depthOf.get(project.parentKey) ?? 0) + 1,
    );
  }
  const root = data.projects[0];
  return (
    <>
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">{data.team}</p>
        <h1 className="text-title font-bold tracking-[-0.02em]">{root?.name ?? "Shared branch"}</h1>
        <p className="text-sm text-muted-foreground">
          Read-only. This link works until {formatDay(data.expiresAt)}.
        </p>
      </header>
      {data.projects.map((project) => (
        <ProjectBlock
          key={project.key}
          project={project}
          depth={depthOf.get(project.key) ?? 0}
          tasks={data.tasks.filter((task) => task.projectKey === project.key)}
        />
      ))}
      {data.moreTasks > 0 && (
        <p className="text-sm text-muted-foreground">
          {data.moreTasks === 1
            ? "1 more task isn't listed."
            : `${data.moreTasks} more tasks aren't listed.`}
        </p>
      )}
    </>
  );
}

function PasscodeForm({ wrong, onSubmit }: { wrong: boolean; onSubmit: (code: string) => void }) {
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (code.trim().length > 0) onSubmit(code.trim());
  };
  return (
    <form onSubmit={submit} className={cn(card, "gap-3 p-4")}>
      <h1 className="text-title font-bold tracking-[-0.02em]">Enter the passcode</h1>
      <p className="text-base text-muted-foreground">
        Whoever sent you this link can tell you the passcode.
      </p>
      <label className="flex flex-col gap-1 text-sm font-medium" htmlFor="share-passcode">
        Passcode
        <input
          id="share-passcode"
          type="password"
          autoComplete="off"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          className="min-h-11 rounded-md border border-border bg-background px-3 text-base"
        />
      </label>
      {wrong && (
        <p role="alert" className="text-sm text-danger">
          That passcode didn&apos;t work, or the link has ended.
        </p>
      )}
      <button
        type="submit"
        className="min-h-11 rounded-md bg-button px-4 text-base font-semibold text-button-foreground"
      >
        Open
      </button>
    </form>
  );
}

export function SharePage({ token }: { token: string }) {
  const [passcode, setPasscode] = useState<string | null>(null);
  const result = useQuery({
    queryKey: ["public", "share", token, passcode] as const,
    queryFn: () => loadShared(token, passcode),
    retry: false,
    refetchOnWindowFocus: false,
  });
  return (
    <PublicFrame>
      <meta name="robots" content="noindex, nofollow" />
      <meta name="referrer" content="no-referrer" />
      {result.isPending && <ListSkeleton />}
      {result.isError && (
        <ErrorNote
          error={result.error}
          fallback="We couldn't load this page just now. Try again in a minute."
          className="text-base"
        />
      )}
      {result.data?.kind === "missing" && (
        <>
          <h1 className="text-title font-bold tracking-[-0.02em]">This link doesn&apos;t work</h1>
          <p role="alert" className="text-base leading-normal">
            It may have ended or been turned off. Ask whoever sent it for a new one.
          </p>
        </>
      )}
      {result.data?.kind === "locked" && (
        <>
          <h1 className="text-title font-bold tracking-[-0.02em]">Too many tries</h1>
          <p role="alert" className="text-base leading-normal">
            This link is paused for a few minutes after several wrong passcodes. Try again later.
          </p>
        </>
      )}
      {result.data?.kind === "passcode" && (
        <PasscodeForm wrong={result.data.wrong} onSubmit={setPasscode} />
      )}
      {result.data?.kind === "ok" && <SharedBranch data={result.data.data} />}
    </PublicFrame>
  );
}
